"""No credentials, CLI, network access, or real workspace writes."""
import asyncio
import contextlib
import json
import os
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

from core import brain, codex_client as codex
import test_integration


class CodexTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, AMADEUS_API_BASE=codex.BASE,
                                     AMADEUS_MODEL=codex.MODEL, AMADEUS_API_KEY="",
                                     AMADEUS_DATA=self.enterContext(tempfile.TemporaryDirectory())))

    async def test_local_configuration_never_accepts_a_key_or_another_model(self):
        self.assertTrue(brain.configured())
        for model, key in [(codex.MODEL, "not-a-key"), ("auto", "")]:
            with self.assertRaises(brain.BrainError):
                await brain.check_connection(codex.BASE, model, key)
        with patch.object(codex, "check", AsyncMock(return_value="ok")):
            self.assertEqual(await brain.check_connection(codex.BASE, codex.MODEL, ""), "ok")

    async def test_stream_only_speaks_final_answer_once(self):
        c = codex.Client(None)
        def event(method, **values):
            return {"method": method, "params": {"threadId": "T", **values}}
        events = [
            event("item/started", item=dict(type="agentMessage", id="1", phase="commentary")),
            event("item/agentMessage/delta", itemId="1", delta="progress"),
            event("item/completed", item=dict(type="agentMessage", id="1", phase="commentary", text="progress")),
            event("item/started", item=dict(type="agentMessage", id="2", phase="final_answer")),
            event("item/agentMessage/delta", itemId="2", delta="answer"),
            event("item/completed", item=dict(type="agentMessage", id="2", phase="final_answer", text="answer")),
            event("turn/completed", turn=dict(id="U", status="completed")),
        ]
        c.read = AsyncMock(side_effect=events)
        self.assertEqual([x async for x in c.stream("T", "U")], ["answer"])

    async def test_camera_only_in_current_input(self):
        data = [{"role": "system", "content": "rules"}, {"role": "assistant", "content": "old"},
                {"role": "user", "content": [{"type": "text", "text": "now"},
                 {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,example"}}]}]
        items = codex.turn_input(data)
        self.assertNotIn("rules", str(items))
        self.assertNotIn("base64", str(items[:-1]))
        self.assertEqual(items[-1]["type"], "image")
        self.assertEqual(items[-2]["text"], "now")

    async def test_interrupt_and_sandbox(self):
        client = codex.Client(None)
        client.rpc = AsyncMock(side_effect=[
            dict(model=codex.MODEL, modelProvider="openai", sandbox={"type": "readOnly"}, thread={"id":"T"}),
            dict(turn={"id":"U"})])
        client.send = AsyncMock()
        ready = asyncio.Event()

        async def wait():
            ready.set()
            await asyncio.Future()

        @contextlib.asynccontextmanager
        async def fixture(*args):
            yield client

        client.read = wait
        with patch.object(codex, "session", fixture):
            gen = codex.generate([{"role":"system", "content":"format"}, {"role":"user", "content":"hi"}])
            task = asyncio.create_task(anext(gen))
            await asyncio.wait_for(ready.wait(), 3)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        first, second = client.rpc.await_args_list
        self.assertEqual(first.kwargs["sandbox"], "read-only")
        self.assertTrue(first.kwargs["ephemeral"])
        self.assertEqual(second.kwargs["effort"], "high")
        self.assertEqual(client.send.await_args.kwargs["method"], "turn/interrupt")

    async def test_reflection_remains_json(self):
        async def model(messages, **kwargs):
            self.assertFalse(kwargs["dialogue"] or kwargs["work"])
            yield '{"memories":[]}'
        with patch.object(codex, "generate", model):
            self.assertEqual(json.loads(await brain.complete([])), {"memories":[]})


    async def test_usage_is_cumulative_private_and_scoped(self):
        from core import codex_activity as activity
        from core.studio import Studio
        db = Studio(os.path.join(os.environ["AMADEUS_DATA"], "runs.db"))
        notify = AsyncMock()
        with activity.track(db, "chat", notify) as run:
            self.assertTrue(run.persist)
            run.info.update(model=codex.MODEL, effort="high")
            await run.event("item/started", {"item":{"type":"reasoning","text":"private"}})
            await run.event("item/started", {"item":{"type":"webSearch","query":"private"}})
            for n in (111, 223, 223):
                await run.event("thread/tokenUsage/updated", {
                    "tokenUsage":{"total":{"totalTokens":n, "inputTokens":100, "outputTokens":n-100,
                                           "other":"private"}, "last":{"totalTokens":9}}})
            with activity.track(db, "memory") as bg:
                bg.info["model"] = codex.MODEL
                self.assertFalse(bg.persist)
            self.assertIs(activity.current(), run)
        self.assertIsNone(activity.current())
        self.assertNotIn("private", str(notify.await_args_list))
        report = db.usage()
        self.assertNotIn("private", str(report))
        self.assertEqual((report["requests"], report["reported"], report["total"]), (2, 1, 223))
        self.assertEqual(report["recent"][0]["tools"], 1)
        self.assertEqual(report["recent"][0]["status"], "interrupted")
        db.put("codex_history", False)
        with activity.track(db, "work") as task:
            self.assertFalse(task.persist)
            task.info["model"] = codex.MODEL
            db.erase()
        self.assertEqual(db.usage()["requests"], 0)
        self.assertFalse(db.get("codex_history", True))

    async def test_camera_and_opt_out_always_start_ephemeral_threads(self):
        from core import codex_activity as activity
        from core.studio import Studio
        db = Studio(os.path.join(os.environ["AMADEUS_DATA"], "runs.db"))
        for keep, camera in [(True, True), (False, False), (True, False)]:
            db.put("codex_history", keep)
            client = codex.Client(None)
            client.rpc = AsyncMock(side_effect=[
                dict(model=codex.MODEL, modelProvider="openai", sandbox={"type":"readOnly"}, thread={"id":"T"}),
                dict(turn={"id":"U"}), {}, {}])
            client.read = AsyncMock(return_value={"method":"turn/completed","params":{
                "threadId":"T","turn":{"id":"U","status":"completed"}}})

            @contextlib.asynccontextmanager
            async def fixture(*args):
                yield client

            data = [{"type":"text", "text":"hi"},
                    {"type":"image_url", "image_url":{"url":"data:image/jpeg;base64,example"}}] if camera else "hi"
            with patch.object(codex, "session", fixture), activity.track(db, "chat") as run:
                msgs = [{"role":"system","content":"rules"},{"role":"user","content":data}]
                self.assertEqual([s async for s in codex.generate(msgs, dialogue=True)], [])
                self.assertEqual(client.rpc.await_args_list[0].kwargs["ephemeral"], camera or not keep)
                self.assertEqual("threadId" in run.info, keep and not camera)
                self.assertEqual("name" in run.info, keep and not camera)


class CodexIntegration(unittest.TestCase):
    def test_http_switch_detail_replay_and_history(self):
        f = test_integration.IntegrationTests()
        self.addCleanup(f.doCleanups)
        f.setUp()
        f.api("connection", "PUT", base=codex.BASE, model=codex.MODEL)
        os.environ.update(AMADEUS_API_BASE="", AMADEUS_MODEL="", AMADEUS_API_KEY="")
        f.boot()
        seen = []

        async def generate(messages, **kwargs):
            seen.append((messages, kwargs))
            yield "EMOTION: curious\nZH: 答案是四。\nJA: 四です。\nAMA"
            yield "DEUS_DETAIL:\nprint(2+2)\nJA: not speech"

        with patch.object(codex, "generate", generate), f.client.websocket_connect("/ws") as ws:
            for confirmed in (False, True):
                ws.send_json({"op":"say", "text":"/work 计算", "work":confirmed})
                f.event(ws, "accepted")
                reply = ws.receive_json()
                while reply["event"] == "delta":
                    self.assertNotIn("print", reply["ja"])
                    reply = ws.receive_json()
                self.assertEqual(reply["event"], "done", reply)
                message = reply["message"]
                self.assertEqual(message["ja"], "四です。")
                self.assertEqual(message["detail"], "print(2+2)\nJA: not speech")
                self.assertNotIn("print", str(f.api("playback/" + str(message["id"]))))
        self.assertEqual([x[1]["work"] for x in seen], [False, True])
        self.assertIn("print(2+2)", str(seen[1][0][1:-1]))
        self.assertEqual(f.api("history")[-1]["detail"], message["detail"])
        f.api("connection", "PUT", base="https://test.invalid/v1", model="fixture")
        self.assertNotIn("print", str(brain._messages("hello", f.api("history"), [], {}, False)))
        f.app.studio.erase()
        with f.app.studio.db() as db:
            self.assertFalse(db.execute("SELECT 1 FROM message_details").fetchone())
