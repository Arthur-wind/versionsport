"""诊断结果须守恒，原始参考、观察证据、人工复核相互分离。"""

import csv
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tools.motion_diagnose import APP, assign, events, evidence, review_bounds, write_report


def frame(t, issue=None, missing=(), armed=True, turn=False):
    return dict(t=t, issue=issue, missing=missing, armed=armed, turn=turn)


class DiagnosisTest(unittest.TestCase):
    def test_local_reference_only_accepts_same_video_and_complete_review(self):
        source = dict(schema="vs-review-1", dataset="local", id="pushup-123", source_sha256="123",
                      intervals=[dict(type="完整周期", start_s=1, end_s=2),
                                 dict(type="休息", start_s=0, end_s=1)])
        self.assertEqual(review_bounds(source, "pushup-123", "123", 3), [1, 2])
        invalid = [dict(source, **fields) for fields in (
            {"id": "squat-123"}, {"source_sha256": "456"}, {"dataset": "repcount"}, {"intervals": []})]
        for kind, start, end in [("待复核", 2, 2.5), ("完整周期", 1.5, 2.5), ("休息", 2, 4),
                                 ("画外中断", math.nan, 3), ("完整周期", True, 3)]:
            invalid.append(dict(source, intervals=source["intervals"]+[dict(type=kind, start_s=start, end_s=end)]))
        for data in invalid:
            with self.subTest(data=data), self.assertRaises(ValueError):
                review_bounds(data, "pushup-123", "123", 3)

    def test_review_with_only_rest_can_detect_false_positives(self):
        source = dict(schema="vs-review-1", dataset="local", id="clip", source_sha256="123",
                      intervals=[dict(type="休息", start_s=0, end_s=3)])
        bounds = review_bounds(source, "clip", "123", 3)
        self.assertEqual(bounds, [])
        rows = list(events([frame(.5)], [(.5, 1.)], bounds, 1))
        self.assertEqual(rows[0]["kind"], "extra")

    def test_one_to_one_shared_boundary_and_extras(self):
        pairs = list(assign([0, 5, 5, 10, 15, 25], [.5, 1.1, 1.8, 2.1, 3.], 10))
        self.assertEqual(pairs, [(0, 0), (1, None), (None, 1), (2, 2), (None, 3), (None, 4)])
        self.assertEqual(list(assign([], [.25], 4)), [(None, 0)])
        self.assertEqual(list(assign([1, 2], [], 4)), [(0, None)])

    def test_bad_boundaries_and_nonchronological_peaks_fail(self):
        for args in [([0], [], 30), ([2, 1], [], 1), ([], [1, 0], 10),
                     ([], [math.nan], 4), ([], [], 0)]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                list(assign(*args))

    def test_equal_counts_still_show_miss_and_extra(self):
        frames = [frame(0), frame(.1, "occluded", ("手肘",)), frame(.6, turn=True), frame(1.5)]
        rows = list(events(frames, [(.6, .8), (1.5, 2.)], [0, 2, 4, 8], 10))
        self.assertEqual([r["kind"] for r in rows], ["missed", "matched", "extra"])
        self.assertEqual([r["prediction"] for r in rows], [None, 1, 2])
        self.assertEqual(rows[0]["issues"], {"occluded": 1})
        self.assertEqual(rows[0]["joints"], {"手肘": 1})
        self.assertEqual(rows[0]["valid"], 1)
        self.assertEqual(rows[1]["start_s"], .4)
        self.assertEqual(rows[1]["return_s"], .8)
        self.assertIsNone(rows[2]["ref"])
        self.assertEqual(rows[2]["frames"], 1)

    def test_no_reference_is_not_an_extra(self):
        rows = list(events([frame(.5)], [(.5, 1.)], None, None))
        self.assertEqual(rows[0]["kind"], "unlabelled")
        self.assertIsNone(rows[0]["start_frame"])
        self.assertEqual(list(events([], [], None, None)), [])

    def test_evidence_describes_observations(self):
        self.assertEqual(evidence([])["signal"], "窗口内无采样")
        self.assertEqual(evidence([frame(.1, "no_person")])["signal"], "无有效帧")
        self.assertEqual(evidence([frame(.1, armed=False)])["signal"], "未见起势状态")
        self.assertEqual(evidence([frame(.1)])["signal"], "未见已确认转折")
        self.assertEqual(evidence([frame(.1, turn=True)])["signal"], "观察到转折状态")

    def test_standalone_output_is_stable_and_non_destructive(self):
        rows = list(events([frame(.1)], [], [0, 10], 10))
        clip = dict(id="id</script>", view="clean", exercise="squat",
                    quality={"status": "review"}, events=rows)
        report = dict(dataset="repcount", clips=[clip])
        with TemporaryDirectory() as td:
            root = Path(td)
            a, b, lab = root / "a", root / "b", root / "lab"
            for location in (lab / "out", APP / "reports" / "motion-v3"):
                with self.assertRaises(ValueError):
                    write_report(report, location, lab)
            write_report(report, a, lab)
            write_report(report, b, lab)
            for path in a.iterdir():
                self.assertEqual(path.read_bytes(), (b/path.name).read_bytes())
            with self.assertRaises(FileExistsError):
                write_report(report, a, lab)
            raw = (a / "diagnosis.html").read_text("utf-8")
            self.assertNotIn("id</script>", raw)
            payload = raw.split('id="payload" type="application/json">', 1)[1].split("</script>", 1)[0]
            self.assertEqual(json.loads(payload), report)
            self.assertEqual(json.loads((a / "diagnosis.json").read_text("utf-8")), report)
            with (a / "diagnosis-events.csv").open(encoding="utf-8", newline="") as f:
                csv_rows = list(csv.DictReader(f))
            self.assertEqual([(r["kind"], r["ref"]) for r in csv_rows], [("missed", "1")])


if __name__ == "__main__":
    unittest.main()
