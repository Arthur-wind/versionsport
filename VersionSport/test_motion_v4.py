"""跨入口和边界回归。只构造关节观测，不依赖真实账号或摄像头。"""
import unittest
from unittest.mock import patch

import test_entry_contract as contract
from test_capture_accuracy import bilateral
from test_scoring_pipeline import pushup, squat
from vision_core import PoseDetector
from file_analyzer import FileAnalyzer
from strength_motion import Support, _recovered
from motion_scoring import Observation


def cropped(angle):
    points = pushup(angle)
    points[27][3] = 0.
    return points


def projected_top(angle=148):
    p = bilateral(angle, angle, .99)
    for side in (0, 1):
        p[11+side][1] = p[23+side][1] - 45
        p[11+side][2] = p[23+side][2] - 78
    return p


def conflict():
    return bilateral(90, 170, .99)


class MotionV4(unittest.TestCase):
    def replay(self, rows, exercise="squat", step=.15):
        with (patch.object(PoseDetector, "__init__", return_value=None),
              patch.object(PoseDetector, "find_pose", lambda _, frame, draw: frame),
              patch.object(PoseDetector, "find_position", lambda _, frame, draw: frame)):
            analyzer = FileAnalyzer.analyzer_factories[exercise]()
            return [analyzer.analyze(row, False, timestamp=i*step) for i, row in enumerate(rows)]

    def test_upper_body_excludes_inferred_alignment_and_requires_visible_knee(self):
        poses = [cropped(a) for a in (170, 145, 120, 95, 90, 105, 125, 145, 170)]
        result = self.replay(poses, "pushup")
        self.assertEqual(result[-1]["count"], 1)
        self.assertTrue(all(r["capture_quality"]["basis"] == "upper_body" for r in result))
        self.assertNotIn("body_line", result[0]["angles"])
        self.assertNotIn("alignment", result[-1]["summary"]["detailed_scores_avg"])
        for p in poses:
            p[25][3] = .6
        self.assertEqual(self.replay(poses, "pushup")[-1]["count"], 0)

    def test_knee_and_ankle_references_cannot_be_stitched(self):
        for first, second, hidden in [(pushup, cropped, None), (cropped, pushup, 25)]:
            rows = [first(a) for a in (170, 145, 120)]
            for a in (95, 90, 105, 125, 145, 170):
                p = second(a)
                if hidden:
                    p[hidden][3] = .1
                rows.append(p)
            self.assertEqual(self.replay(rows, "pushup")[-1]["count"], 0)

    def test_cropped_elbow_motion_without_body_travel_is_not_a_rep(self):
        rows = []
        for x in (105, 117, 130, 146, 154, 146, 130, 117, 105):
            p = cropped(170)
            p[13][1] = x
            rows.append(p)
        result = self.replay(rows, "pushup")
        self.assertLess(result[4]["angles"]["left_elbow"], 90)
        self.assertIsNone(result[-1]["summary"])

    def test_cropped_standing_or_folded_torso_is_not_a_pushup(self):
        for knee in ((130, 300), (50, 10)):
            rows = [cropped(a) for a in (170, 145, 120, 95, 90, 105, 145, 170)]
            for p in rows:
                p[25][1:3] = knee
            self.assertFalse(any(r["capture_ready"] for r in self.replay(rows, "pushup")))

    def test_oblique_squat_start_requires_bilateral_extension(self):
        top = projected_top()
        self.assertTrue(self.replay([top])[0]["capture_ready"])
        top[26][3] = .2
        self.assertFalse(self.replay([top])[0]["capture_ready"])
        self.assertFalse(self.replay([bilateral(148, 148, .99)])[0]["capture_ready"])

    def test_conflict_never_supplies_a_missing_turn(self):
        rows = [squat(a) for a in (170, 145, 125)] + [conflict(), squat(130), squat(170)]
        out = self.replay(rows)
        self.assertEqual(out[3]["capture_status"], "unstable")
        self.assertFalse(out[3]["pose_detected"])
        self.assertEqual(out[-1]["count"], 0)

    def test_conflict_cannot_connect_a_long_gap_or_relocated_support(self):
        rows = [squat(a) for a in (170, 145, 120, 95, 90)] + [conflict(), squat(125), squat(170)]
        self.assertEqual(self.replay(rows)[-1]["count"], 1)
        self.assertEqual(self.replay(rows, step=.25)[-1]["count"], 0)
        rows[5][27][1] += 55
        self.assertEqual(self.replay(rows)[-1]["count"], 0)

    def test_recovery_needs_both_heights_same_side_and_range(self):
        def support(height, shoulder, extension=1.9):
            return Support(1, height, shoulder, .5, .5, extension)

        ref = {0: support(1.5, 2.5)}
        bottom = Observation(90, {}, {}, "", support={0: support(.6, 1.6, 1.)})
        def recovered(end, side=0):
            current = Observation(152, {}, {}, "", support={side: end})
            return _recovered(current, ref, bottom, (.05, .05, .05), True)

        self.assertTrue(recovered(support(1.45, 2.45)))
        self.assertFalse(recovered(support(1.45, 2.15)))
        self.assertFalse(recovered(support(1.12, 2.45)))
        self.assertFalse(recovered(support(1.45, 2.45), 1))
        self.assertFalse(recovered(support(1.45, 2.45, 1.4)))

    def test_three_entries_agree_on_projected_cropped_and_interrupted_cycles(self):
        # 复用协议夹具，不重新收集或运行整套旧测试。
        poses = [projected_top()] + [bilateral(a, a, .99) for a in (125, 95, 90, 120)] + [projected_top()]
        for name, rows in (
            ("squat", poses),
            ("pushup", [cropped(a) for a in (170, 145, 120, 95, 90, 105, 125, 145, 170)]),
            ("squat", [squat(a) for a in (170, 145, 120, 95, 90)] + [conflict(), squat(125), squat(170)]),
        ):
            with self.subTest(name=name):
                check = contract.EntryContractTests()
                try:
                    check.setUp()
                    check.compare(name, contract.track(rows), 1)
                finally:
                    check.doCleanups()


if __name__ == "__main__":
    unittest.main()
