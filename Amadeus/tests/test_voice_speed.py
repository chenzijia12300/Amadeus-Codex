"""Check the isolated speech runtime without GPU, real weights or a network."""
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
from core import voice, voice_worker


class Engine:
    def __init__(self):
        self.configs = SimpleNamespace(device="cuda:0", t2s_weights_path="model.ckpt")
        self.freed = 0
        self.bert = []
        self.runs = []
        self.fail = False

    def init_bert_weights(self, path):
        self.bert.append(path)

    def empty_cache(self):
        self.freed += 1

    def run(self, args):
        self.runs.append(args)
        if self.fail:
            self.fail = False
            raise RuntimeError("capture unsupported")
        yield 48000, np.ones(12000, dtype=np.int16)


class VoiceModes(unittest.TestCase):
    def setUp(self):
        self.engine = voice_worker.japanese_runtime(
            Engine, {"text_lang": "ja", "prompt_lang": "ja"})()
        profiles = SimpleNamespace(parameters=lambda text, style: ("base", {
            "sample_steps": 32, "use_cuda_graph": False, "seed": 12345}))
        self.synth = voice_worker.Synthesizer(self.engine, profiles)
        self.synth.refs.add("calm")

    def test_startup_mode_environment(self):
        for value in ("original", "balanced", "fast", "invalid"):
            with patch.dict(os.environ, AMADEUS_GSV_MODE=value):
                self.assertEqual(voice.Voice(Path(".")).mode, "fast" if value == "invalid" else value)

    def test_live_switch_and_cpu(self):
        for mode in ("fast", "balanced", "original"):
            raw, style, model = self.synth.render("確認です。", "calm", mode)
            self.assertTrue(raw.startswith(b"RIFF"))
            self.assertEqual((style, model), ("calm", "base"))
        self.assertEqual([r["sample_steps"] for r in self.engine.runs], [8, 16, 32])
        self.assertEqual([r["use_cuda_graph"] for r in self.engine.runs], [True, True, False])
        self.engine.configs.device = "cpu"
        cpu = voice_worker.Synthesizer(self.engine, self.synth.profiles)
        cpu.refs.add("calm")
        cpu.render("確認です。", "calm", "fast")
        self.assertEqual(self.engine.runs[-1]["sample_steps"], 32)

    def test_fallback_preserves_seed(self):
        self.engine.fail = True
        self.synth.render("確認です。", "calm", "fast")
        self.assertFalse(self.synth.accelerated)
        self.assertFalse(self.engine.quick)
        self.assertEqual([r["sample_steps"] for r in self.engine.runs], [8, 32])
        self.assertEqual([r["seed"] for r in self.engine.runs], [12345, 12345])

    def test_cleanup_period_and_bert(self):
        self.engine.init_bert_weights("unused")
        self.assertEqual(self.engine.bert, [])
        other = voice_worker.japanese_runtime(Engine, {"text_lang":"zh", "prompt_lang":"ja"})()
        other.init_bert_weights("needed")
        self.assertEqual(other.bert, ["needed"])
        self.engine.quick = True
        for _ in range(11):
            self.engine.empty_cache()
        self.assertEqual(self.engine.freed, 0)
        self.engine.empty_cache()
        self.assertEqual(self.engine.freed, 1)
        self.engine.quick = False
        self.engine.empty_cache()
        self.assertEqual(self.engine.freed, 2)
