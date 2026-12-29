"""Desktop grants and speech latency, without a real Codex or voice engine."""
import asyncio
import os
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from core import brain, codex_activity, codex_client
import test_integration


class DesktopAccess(unittest.TestCase):
    def setUp(self):
        f = self.f = test_integration.IntegrationTests()
        self.addCleanup(f.doCleanups)
        f.setUp()
        f.api("connection", "PUT", base=codex_client.BASE, model=codex_client.MODEL)

    def reload(self):
        os.environ.update(AMADEUS_API_BASE="", AMADEUS_API_KEY="", AMADEUS_MODEL="")
        self.f.boot()
        self.f.app.desktop_engine = True

    def grant(self, level, remember=False):
        return self.f.api("computer-access", "PUT", mode=level, confirmed=True, remember=remember,
                          target=self.f.api()["brain"]["provider"])["brain"]

    def test_require_desktop_confirmation_and_current_session(self):
        f = self.f
        self.assertIsNone(f.api()["brain"]["computer"])
        body = dict(mode="keyboard", target=f.api()["brain"]["provider"])
        url = "/api/computer-access"
        self.assertEqual(f.client.put(url, json=dict(body, confirmed=True)).status_code, 403)
        f.app.desktop_engine = True
        self.assertEqual(f.client.put(url, json=body).status_code, 400)
        self.assertEqual(f.api()["brain"]["computer"]["mode"], "off")
        current = self.grant("keyboard")
        self.assertFalse(current["computer"]["remember"])
        self.assertEqual(f.client.put(url, json=dict(body, confirmed=True)).status_code, 400)
        self.reload()
        self.assertEqual(f.api()["brain"]["computer"]["mode"], "off")
        self.grant("voice", remember=True)
        self.reload()
        self.assertEqual(f.api()["brain"]["computer"], dict(mode="voice", remember=True))
        self.assertEqual(f.api("session", "POST")["brain"]["computer"]["mode"], "off")
        self.assertEqual(f.client.put(url, json=dict(body, confirmed=True)).status_code, 400)

    def test_provider_change_and_revoke(self):
        f = self.f
        f.app.desktop_engine = True
        self.grant("keyboard", True)
        self.grant("off")
        self.reload()
        self.assertEqual(f.api()["brain"]["computer"]["mode"], "off")
        self.grant("voice", True)
        f.api("connection", "PUT", base="https://example.invalid/v1", model="other")
        self.assertIsNone(f.api()["brain"]["computer"])
        f.api("connection", "PUT", base=codex_client.BASE, model=codex_client.MODEL)
        self.assertEqual(f.api()["brain"]["computer"]["mode"], "off")

    def test_keyboard_mic_camera_and_task_boundaries(self):
        f = self.f
        f.app.desktop_engine = True
        seen = []

        async def generate(messages, **options):
            run = codex_activity.current()
            seen.append((run.full_access, options["work"], run.binding_key))
            yield "EMOTION: neutral\nZH: 测试完成。\nJA: 確認したわ。"

        def complete(ws):
            f.event(ws, "accepted")
            event = ws.receive_json()
            while event["event"] == "delta":
                event = ws.receive_json()
            self.assertEqual(event["event"], "done", event)

        recog = SimpleNamespace(finish=lambda: "听得见吗？")
        with patch.object(codex_client, "generate", generate), patch.object(f.app.asr, "Recognizer", return_value=recog), \
                f.client.websocket_connect("/ws") as ws:
            sid = f.api()["session"]
            target = self.grant("keyboard")["provider"]
            for text, extra, full in [
                ("普通消息", {"target": target}, True),
                ("没有绑定权限", {"full_access": True}, False),
                ("相机取图失败", {"target": target, "chatOnly": True}, False),
                ("/work 测试", {"target": target, "work": True}, False),
            ]:
                ws.send_json(dict(op="say", text=text, **extra))
                complete(ws)
                self.assertEqual(seen[-1], (full, extra.get("work", False), sid + (":computer" if full else "")))
            ws.send_json(dict(op="say", text="/work 测试", target=target, work=True, camera="image"))
            self.assertIn("摄像头", f.event(ws, "error")["detail"])
            for level, allowed in [("keyboard", False), ("voice", True), ("off", False)]:
                target = self.grant(level)["provider"]
                ws.send_json(dict(op="mic", on=True, target=target))
                self.assertTrue(f.event(ws, "mic")["on"])
                ws.send_json(dict(op="mic", on=False))
                self.assertFalse(f.event(ws, "mic")["on"])
                complete(ws)
                self.assertEqual(seen[-1][0], allowed)

    def test_voice_settings_and_preload(self):
        f = self.f
        self.assertFalse(f.api()["voice_preload"])
        with patch.object(f.app.voice, "start", new_callable=AsyncMock) as start, \
                patch.object(f.app.voice, "speak", new_callable=AsyncMock) as speak:
            status = f.api("voice/mode", "PUT", mode="balanced", preload=True)
            self.assertTrue(status["voice_preload"])
            f.api()
            start.assert_awaited_once()
            speak.assert_awaited_once()
            f.api("voice/mode", "PUT", mode="original", preload=False)
        self.reload()
        self.assertEqual(f.api()["voice_mode"], "original")
        self.assertFalse(f.api()["voice_preload"])

    def test_spoken_intro_closes_before_detail_body(self):
        async def run():
            closed = []
            async def tokens(messages, **options):
                yield "EMOTION: neutral\nZH: 已完成。\nJA: 終わったわ。\nAMA"
                yield "DEUS_DETAIL:\n"
                self.assertEqual(closed, ["終わったわ。"])
                yield "print('detail')"
            with patch.object(codex_client, "generate", tokens):
                async for part in brain.reply("试试", [], [], {}, with_pairs=True):
                    if part.get("complete") and "detail" not in part:
                        closed.append(part["ja"])
                self.assertEqual(part["detail"], "print('detail')")
        asyncio.run(run())
