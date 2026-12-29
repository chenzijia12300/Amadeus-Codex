from unittest import TestCase

from core.performance import plan


class CaptionTests(TestCase):
    def test_unequal_sentence_counts(self):
        zh = "先打开页面，再发截图。"
        ja = "開いてね。画像を送って。"
        cues = plan([("neutral", zh, ja)])
        self.assertEqual([c["zh"] for c in cues], ["先打开页面，", "再发截图。"])
        self.assertEqual("".join(c["ja"] for c in cues), ja)

    def test_worker_split_does_not_repeat_the_chinese_paragraph(self):
        zh = "这是一段没有句号的文字" * 40
        ja = "あ" * 712
        cues = plan([("neutral", zh, ja)])
        self.assertEqual(len(cues), 3)
        for key, text in [("zh", zh), ("ja", ja)]:
            self.assertEqual("".join(c[key] for c in cues), text)
