"""用人工构造的关节轨迹验证捕捉规则。不估计真人视频上的识别准确率。"""
import json
import math
import sys
import unittest
from unittest.mock import patch

from file_analyzer import FileAnalyzer
from motion_scoring import Observation, Repetitions
from vision_core import PoseDetector

with patch("dotenv.load_dotenv", return_value=False):
    from test_scoring_pipeline import MOVEMENTS, jumping_jack, plank, squat


ANGLES = (170, 145, 120, 95, 90, 105, 125, 145, 170)


def bilateral(left, right, visibility):
    points, far = squat(left), squat(right)
    for i in (11, 23, 25, 27):
        points[i + 1] = [i + 1, far[i][1] + 10, far[i][2], visibility]
    return points


def repeated_cycles():
    # 相位相对采样点逐渐漂移。每条轨迹恰好四次，末帧取回位后的第一个采样点。
    for name, (build, _, angles) in MOVEMENTS.items():
        periods = ((.66, .75, .80, .87, .95, 1., 1.1, 1.2, 1.3, 1.4) if name == "jumping_jack"
                   else (1., 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 2.))
        for fps in (4, 6, 8, 10):
            for seconds in periods:
                wave = [.5 * (1 - math.cos(2 * math.pi * i / (fps * seconds)))
                        for i in range(1 + math.ceil(4 * seconds * fps))]
                poses = [build(angles[0] + (angles[-1] - angles[0]) * v) for v in wave]
                yield name, fps, seconds, poses


def isolated_peaks():
    # 未达标便停住，加入轻微抖动和一帧伪峰。6 个动作 × 4 种帧率 × 5 种停留位置。
    for name, (build, _, angles) in MOVEMENTS.items():
        start, peak = angles[0], angles[-1]
        for fps in (4, 6, 8, 10):
            for fraction in (.60, .65, .70, .75, .80):
                hold = start + (peak - start) * fraction
                mid = (start + hold) / 2
                # 弓步蹲最深的负例停在 106°，抖动后仍须大于 105° 的达标线。
                samples = (start, mid, hold - .5, hold, peak, hold + .5, hold, mid, start)
                yield name, fps, fraction, [build(a) for a in samples]


class CaptureAccuracyTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(PoseDetector, "__init__", return_value=None))
        self.enterContext(patch.object(PoseDetector, "find_pose", lambda self, frame, draw: frame))
        self.enterContext(patch.object(PoseDetector, "find_position", lambda self, frame, draw: frame))

    def replay(self, poses, exercise="squat", step=.15, timestamps=None, analyzer=None):
        analyzer = analyzer or FileAnalyzer.analyzer_factories[exercise]()
        frames = []
        for i, pose in enumerate(poses):
            t = timestamps[i] if timestamps else step * i
            result = analyzer.analyze(pose, draw=False, timestamp=t)
            result.pop("img")
            json.dumps(result, allow_nan=False)
            self.assertEqual(result["capture_ready"], result["capture_status"] == "ready")
            self.assertTrue(result["capture_hint"])
            frames.append(result)
        return frames

    def test_six_dynamic_exercises_calibrate_and_count_clean_returns(self):
        for name, (build, _, outbound) in MOVEMENTS.items():
            with self.subTest(name=name):
                full = outbound + outbound[-2::-1]
                frames = self.replay([build(a) for a in full], name, step=.25)
                self.assertTrue(frames[0]["capture_ready"])
                self.assertEqual(frames[3]["capture_status"], "tracking")
                self.assertEqual(frames[-1]["count"], 1)
                self.assertFalse(self.replay([build(outbound[-1])], name)[0]["capture_ready"])

    def test_visibility_requires_one_complete_side_or_both_for_bilateral_actions(self):
        required = {"squat": 4, "pushup": 5, "lunge": 8, "shoulder_press": 4,
                    "bicep_curl": 4, "jumping_jack": 8, "plank": 4}
        for name, count in required.items():
            with self.subTest(exercise=name):
                if name == "plank":
                    pose = plank()
                else:
                    build, _, angles = MOVEMENTS[name]
                    pose = build(angles[0])
                clear, empty = self.replay([pose, []], name)
                self.assertEqual(clear["capture_quality"], {
                    "required": count, "visible": count, "reason": "clear", "missing": [],
                })
                self.assertEqual(empty["capture_quality"]["visible"], 0)
                self.assertEqual(empty["capture_quality"]["reason"], "no_person")
                pose[11][3] = .64
                hidden = self.replay([pose], name)[0]
                label = "左肩部" if count == 8 else "肩部"
                self.assertEqual(hidden["capture_quality"], {
                    "required": count, "visible": count - 1, "reason": "occluded", "missing": [label],
                })
                self.assertIn(label, hidden["capture_hint"])
                self.assertFalse(hidden["capture_ready"])

        different_sides = bilateral(170, 170, .99)
        different_sides[25][3] = different_sides[28][3] = 0
        split = self.replay([different_sides])[0]
        self.assertFalse(split["pose_detected"])
        self.assertEqual(split["capture_quality"]["visible"], 3)

    def test_multi_joint_loss_interrupts_even_a_brief_dropout(self):
        poses = [squat(a) for a in ANGLES]
        poses[3][25][3] = poses[3][27][3] = 0.
        frames = self.replay(poses)
        self.assertEqual(frames[3]["capture_quality"]["missing"], ["膝盖", "脚踝"])
        self.assertIsNone(frames[-1]["summary"])

    def test_one_brief_missing_knee_is_not_an_invented_peak(self):
        points = [squat(a) for a in ANGLES]
        points[3][25][3] = .1
        frames = self.replay(points)
        self.assertEqual(frames[3]["capture_status"], "missing")
        self.assertFalse(frames[3]["pose_detected"])
        self.assertEqual(frames[-1]["count"], 1)  # 仍有另一个可信的 90 度帧
        self.assertEqual(self.replay(points, step=.25)[-1]["count"], 0)
        points[4][25][3] = .1
        self.assertEqual(self.replay(points)[-1]["count"], 0)
        points[3] = []
        points[4] = squat(90)
        self.assertEqual(self.replay(points)[-1]["count"], 0)

    def test_repeated_cycles_across_cadences_and_frame_rates(self):
        for name, fps, seconds, poses in repeated_cycles():
            with self.subTest(name=name, fps=fps, duration=seconds):
                count = self.replay(poses, name, step=1 / fps)[-1]["count"]
                self.assertLessEqual(count, 4)
                # 4 fps 快跳有时没有一帧达到目标角度，不推算缺失的动作。
                if name != "jumping_jack" or fps >= 6 or seconds >= 1.:
                    self.assertEqual(count, 4)
                elif seconds == .75:
                    self.assertEqual(count, 0)

    def test_clear_side_overrides_weak_side_but_never_invents_symmetry(self):
        frames = self.replay([bilateral(a, 170, .65) for a in ANGLES])
        self.assertEqual(frames[-1]["count"], 1)
        self.assertNotIn("right_knee", frames[4]["angles"])
        self.assertNotIn("symmetry", frames[-1]["summary"]["detailed_scores_avg"])
        points = [bilateral(a, a, .58) for a in ANGLES]
        for pose in points:
            for joint in (11, 23, 25, 27):
                pose[joint][3] = .58
        self.assertTrue(all(not f["pose_detected"] for f in self.replay(points)))

    def test_conflicting_high_confidence_sides_are_not_averaged(self):
        poses = [bilateral(a, 170, .99) for a in (170, 125, 90, 30, 25, 105, 145, 170)]
        frames = self.replay(poses, step=.25)
        self.assertEqual(frames[2]["capture_status"], "unstable")
        self.assertIsNone(frames[-1]["summary"])

    def test_isolated_spike_during_partial_hold_does_not_complete_a_rep(self):
        angles = (170, 140, 125, 125, 90, 125, 125, 140, 170)
        self.assertIsNone(self.replay([squat(a) for a in angles], step=.25)[-1]["summary"])
        for name, fps, fraction, poses in isolated_peaks():
            with self.subTest(exercise=name, fps=fps, fraction=fraction):
                self.assertIsNone(self.replay(poses, name, step=1 / fps)[-1]["summary"])

    def test_deliberate_peak_after_partial_hold_is_still_counted(self):
        for name, (build, _, angles) in MOVEMENTS.items():
            with self.subTest(exercise=name):
                start, mid, _, peak = angles
                hold = start + (peak - start) * .75
                poses = [build(a) for a in (start, mid, hold, hold, peak, peak, hold, mid, start)]
                self.assertEqual(self.replay(poses, name, step=.25)[-1]["count"], 1)

    def test_sudden_position_change_breaks_the_cycle(self):
        poses = [squat(a) for a in ANGLES]
        for pose in poses[4:]:
            for point in pose:
                point[1] += 250
        frames = self.replay(poses)
        self.assertEqual(frames[4]["capture_status"], "unstable")
        self.assertEqual(frames[4]["capture_quality"]["reason"], "unstable")
        self.assertIsNone(frames[-1]["summary"])

    def test_jumping_jack_requires_lateral_foot_separation(self):
        poses = []
        for angle in (10, 60, 110, 170, 110, 60, 10):
            pose = jumping_jack(angle)
            pose[27][1:3] = [130, 300 + angle / 2]
            pose[28][1:3] = [170, 300 - angle / 2]
            poses.append(pose)
        frames = self.replay(poses, "jumping_jack", step=.25)
        self.assertAlmostEqual(frames[3]["angles"]["leg_ratio"], .8)
        self.assertIsNone(frames[-1]["summary"])

    def test_plank_reversed_clock_does_not_credit_the_same_period_twice(self):
        frames = self.replay([plank()] * 5, "plank", timestamps=[0, .4, .6, .2, .7])
        self.assertEqual(frames[3]["capture_status"], "unstable")
        self.assertIsNone(frames[-1]["summary"])

    def test_begin_work_preserves_only_an_immediately_valid_start(self):
        for final_angle, first_time, expected in ((170, 1.5, 1), (130, 1.5, 0), (170, 4., 0)):
            with self.subTest(final_angle=final_angle, first_time=first_time):
                analyzer = FileAnalyzer.analyzer_factories["squat"]()
                warmup = [squat(a) for a in (170, 130, 90, 125, 170, final_angle)]
                self.assertEqual(self.replay(warmup, analyzer=analyzer, step=.25)[-1]["count"], 1)
                analyzer.begin_work(first_time)
                result = self.replay([squat(a) for a in (130, 90, 125, 170)], analyzer=analyzer,
                                     timestamps=[first_time + .3 * i for i in range(4)])[-1]
                self.assertEqual(result["count"], expected)
                if expected:
                    self.assertEqual(result["summary"]["duration_seconds"], .9)

    def test_plank_begin_work_does_not_accrue_preparation(self):
        analyzer = FileAnalyzer.analyzer_factories["plank"]()
        self.replay([plank()] * 3, step=.5, analyzer=analyzer)
        analyzer.begin_work(1.5)
        frames = self.replay([plank()] * 3, analyzer=analyzer, timestamps=[1.5, 2., 2.5])
        self.assertTrue(frames[0]["capture_ready"])
        self.assertIsNone(frames[1]["summary"])
        self.assertEqual(frames[-1]["summary"]["duration_seconds"], 1.)

    def test_nonfinite_angles_and_timestamps_cannot_enter_summary(self):
        for angle, time in ((float("nan"), .8), (181, .8), (85, float("inf"))):
            reps = Repetitions("squat")
            for a, t in ((170, 0.), (130, .3), (90, .6), (angle, time), (125, 1.), (170, 1.3)):
                reps.observe(Observation(a, {"angle": 90}, {}, "测试"), t)
            self.assertIsNone(reps.summary.result())


def replay_benchmark(factories, detector):
    totals = {name: 0 for name in MOVEMENTS}
    mismatches = []
    false_positives = 0
    with (patch.object(detector, "__init__", return_value=None),
          patch.object(detector, "find_pose", lambda self, frame, draw: frame),
          patch.object(detector, "find_position", lambda self, frame, draw: frame)):
        for name, fps, period, poses in repeated_cycles():
            analyzer = factories[name]()
            for i, pose in enumerate(poses):
                frame = analyzer.analyze(pose, draw=False, timestamp=i / fps)
            count = frame["count"]
            totals[name] += count
            if count != 4:
                mismatches.append(dict(exercise=name, fps=fps, period=period, counted=count))
        for name, fps, _, poses in isolated_peaks():
            analyzer = factories[name]()
            for i, pose in enumerate(poses):
                frame = analyzer.analyze(pose, draw=False, timestamp=i / fps)
            false_positives += frame["count"]
    return dict(counted=sum(totals.values()), by_exercise=totals, mismatches=mismatches,
                false_positives=false_positives)


def compare_baseline(revision):
    """只在显式命令行对照时加载固定的本地 Git 版本，不检出文件或切换工作区。"""
    import subprocess
    from pathlib import Path
    from types import ModuleType

    with patch.dict(sys.modules):
        for name in ("vision_core", "motion_scoring", "exercise_analyzers", "file_analyzer"):
            file = f"{revision}:VersionSport/{name}.py"
            source = subprocess.check_output(["git", "--no-optional-locks", "show", file],
                                             cwd=Path(__file__).resolve().parent)
            module = sys.modules[name] = ModuleType(name)
            exec(compile(source, file, "exec"), module.__dict__)
        old = replay_benchmark(sys.modules["file_analyzer"].FileAnalyzer.analyzer_factories,
                               sys.modules["vision_core"].PoseDetector)
    new = replay_benchmark(FileAnalyzer.analyzer_factories, PoseDetector)
    print(json.dumps(dict(input="synthetic joint coordinates only", expected=960, isolated_peaks=120,
                          baseline=revision,
                          before=old, current=new), indent=2))


if __name__ == "__main__":
    if sys.argv[1:] == ["--compare-baseline"]:
        compare_baseline("41caba60acaaa8a5d4c675f15277a777267e8251")
    elif sys.argv[1:] == ["--compare-capture"]:
        compare_baseline("87ddabcf000f57cd2a128a30480099bfd2fcd3ef")
    else:
        unittest.main()
