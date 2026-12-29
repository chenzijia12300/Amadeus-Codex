"""Real Studio + Codex adapter, transport replaced. No account or network."""
import contextlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core import brain, codex_activity as activity, codex_client as codex
from core.studio import Studio


class Transport(codex.Client):
    def __init__(self):
        super().__init__(None)
        self.sent = []
        self.total = {}
        self.events = []
        self.owner = "profile"

    async def rpc(self, method, **args):
        self.sent.append((method, args))
        if method in ("thread/start", "thread/resume"):
            tid = args.get("threadId", f"test-{len(self.sent)}")
            return dict(model=codex.MODEL, modelProvider="openai",
                        sandbox={"type":"readOnly"}, thread={"id":tid})
        if method == "turn/start":
            tid = args["threadId"]
            turn = str(len(self.sent))
            n = self.total.get(tid, 0) + 1
            self.total[tid] = n
            def event(name, **d):
                return dict(method=name, params=dict(threadId=tid, turnId=turn, **d))
            def counts(x):
                return dict(inputTokens=100*x, cachedInputTokens=90*x,
                            outputTokens=20*x, totalTokens=120*x)
            self.events = [
                event("item/completed", item=dict(type="agentMessage", phase="final_answer", id="a",
                                                text="EMOTION: neutral\nZH: 好。\nJA: はい。")),
                event("thread/tokenUsage/updated", tokenUsage=dict(last=counts(1),
                      total=counts(n), modelContextWindow=20000)),
                event("turn/completed", turn={"id":turn, "status":"completed"})]
            return {"turn":{"id":turn}}
        return {}

    async def read(self):
        return self.events.pop(0)


class ThreadTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        data = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, AMADEUS_API_BASE=codex.BASE, AMADEUS_API_KEY="",
                                    AMADEUS_MODEL=codex.MODEL, AMADEUS_DATA=data))
        self.path = Path(data)/"test.db"
        self.db = Studio(self.path)
        self.client = Transport()

        @contextlib.asynccontextmanager
        async def connect(*args):
            yield self.client
        self.enterContext(patch.object(codex, "session", connect))

    async def say(self, text, notes=None):
        data = self.db.accept(text, "keyboard")
        history = self.db.history(prompt=True, before=data["message"]["id"])
        with activity.track(self.db, "chat"):
            async for reply in brain.reply(text, history, notes or [], self.db.dialogue_state()):
                pass
            return self.db.finish(**reply)["activity"]

    def calls(self, name):
        return [args for method,args in self.client.sent if method == name]

    async def test_reuse_deltas_restart_and_usage(self):
        notes = [{"kind":"fact", "content":"独特回忆内容"}]
        one = await self.say("红色木盒", notes)
        two = await self.say("刚才说的是什么？", notes)
        self.assertEqual(one["threadId"], two["threadId"])
        self.assertEqual(len(self.calls("thread/start")), 1)
        self.assertEqual(two["mode"], "continued")
        first, second = self.calls("turn/start")
        self.assertIn("独特回忆内容", str(first))
        self.assertNotIn("独特回忆内容", str(second))
        self.assertNotIn("红色木盒", str(second))
        self.assertNotIn("developerInstructions", second)
        self.assertEqual(two["usage"]["totalTokens"], 120)
        report = self.db.usage()
        self.assertEqual((report["total"],report["measured"],report["cached"]), (240,200,180))
        self.assertEqual(report["context"], {"used":120,"limit":20000})
        self.assertNotIn("独特回忆内容", str(self.db.codex_thread(self.db.get("session"))))
        self.db = Studio(self.path)
        self.client = Transport()
        three = await self.say("还在吗？")
        self.assertEqual(three["mode"], "resumed")
        self.assertEqual(three["threadId"], one["threadId"])
        self.assertNotIn("developerInstructions", self.calls("thread/resume")[0])
        self.assertEqual(three["usage"]["totalTokens"], 120)
        self.assertEqual(self.db.usage()["total"], 360)
        self.assertNotIn("红色木盒", str(self.calls("turn/start")[0]))

    async def test_session_switch_forget_and_erase(self):
        a = self.db.get("session")
        one = await self.say("我叫晓曦。")
        self.db.new_session()
        b = self.db.get("session")
        two = await self.say("第二次")
        self.assertNotEqual(one["threadId"],two["threadId"])
        self.db.new_session(resume=a, expected=b)
        three = await self.say("原会话")
        self.assertEqual(three["threadId"],one["threadId"])
        self.assertEqual(three["mode"],"resumed")
        self.assertTrue(self.db.accept("请忘掉我的名字。","keyboard")["changes"]["removed"])
        self.assertIsNone(self.db.codex_thread(a))
        self.assertIsNone(self.db.codex_thread(b))
        four = await self.say("新的对话")
        self.assertNotEqual(four["threadId"], one["threadId"])
        self.assertNotIn("晓曦", str(self.calls("turn/start")[-1]))
        self.db.erase()
        self.assertIsNone(self.db.codex_thread(a))
        self.assertEqual(self.db.usage(a)["requests"], 0)

    async def test_private_sessions_are_memory_only(self):
        self.db.put("codex_history", False)
        a = self.db.get("session")
        self.assertNotIn("threadId", await self.say("现在开始"))
        self.db.new_session()
        await self.say("别的会话")
        self.db.new_session(resume=a)
        self.assertEqual((await self.say("继续"))["mode"], "continued")
        self.assertEqual(len(self.calls("thread/start")), 2)
        self.assertTrue(all(item["ephemeral"] for item in self.calls("thread/start")))
        self.assertIsNone(self.db.codex_thread(a))
        self.db.barrier()
        self.assertEqual((await self.say("换个话题"))["mode"], "new")
        self.assertNotIn("test-",str(self.db.usage()))

    async def test_compaction_restores_dynamic_context_without_repeating_persona(self):
        one = await self.say("先说一句")
        async def compact(method, **args):
            if method == "thread/compact/start":
                self.client.events = [dict(method="turn/completed",params={
                    "threadId":one["threadId"],"turn":{"status":"completed"}})]
            return await Transport.rpc(self.client,method,**args)
        self.client.rpc = compact
        with patch.object(codex, "COMPACT_AT", 100):
            two = await self.say("继续")
        self.assertTrue(two["compacted"])
        self.assertEqual(len(self.calls("thread/start")), 1)
        self.assertEqual(len(self.calls("thread/compact/start")), 1)
        sent = str(self.calls("turn/start")[-1])
        self.assertIn("恢复通话", sent)
        self.assertIn("情绪", sent)
        self.assertNotIn("先说一句", sent)
        self.assertNotIn("developerInstructions", sent)

    async def test_changed_account_never_receives_prior_thread(self):
        await self.say("之前")
        self.client.owner = "other"
        with self.assertRaises(brain.BrainError):
            await self.say("换了账号")
        self.assertEqual(len(self.calls("turn/start")), 1)

    async def test_multi_step_usage_and_compaction(self):
        with activity.track(self.db,"chat") as run:
            run.set_baseline({"inputTokens":6000,"cachedInputTokens":5500,"totalTokens":6100})
            await run.event("item/started",{"item":{"type":"contextCompaction"}})
            for i in (1,2,2):
                await run.event("thread/tokenUsage/updated",{"tokenUsage":{
                    "total":{"inputTokens":6000+300*i,"cachedInputTokens":5500+100*i,"totalTokens":6100+340*i},
                    "last":{"totalTokens":340},"modelContextWindow":10000}})
            self.assertTrue(run.info["compacted"])
            self.assertEqual(run.info["usage"],dict(inputTokens=600,cachedInputTokens=200,totalTokens=680))
            self.assertEqual(run.info["context"]["used"],340)
