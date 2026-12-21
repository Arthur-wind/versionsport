"""用同一组可控关节坐标检验图片、视频和实时帧的评分路径。"""

import math
import unittest
from unittest.mock import patch

import cv2
import numpy as np

import api_server as api
from file_analyzer import FileAnalyzer
from vision_core import PoseDetector


FPS = 4
FRAME = np.zeros((320, 320, 3), dtype=np.uint8)
RGBA = cv2.cvtColor(FRAME, cv2.COLOR_BGR2RGBA).tobytes()
PNG = cv2.imencode(".png", FRAME)[1].tobytes()


def landmarks(coords):
    # [编号, x, y, 可见度]。未指定的关节均不可见，不能用于补齐另一侧。
    points = [[i, 0, 0, 0.] for i in range(33)]
    for index, (x, y) in coords.items():
        points[index] = [index, x, y, .99]
    return points


def squat(knee_angle):
    """左侧拍摄，踝和膝固定，大腿绕膝旋转，肩位于髋上方。"""
    theta = math.radians(knee_angle)
    hip_x = 210 - 75 * math.sin(theta)
    hip_y = 210 + 75 * math.cos(theta)
    return landmarks({
        11: (hip_x, hip_y - 90), 23: (hip_x, hip_y), 25: (210, 210), 27: (210, 285)
    })


def pushup(elbow_angle):
    # 腕点在肘点正下方。肩髋踝沿同一条倾斜直线移动。
    theta = math.radians(elbow_angle)
    x, y = 105 - 50 * math.sin(theta), 200 + 50 * math.cos(theta)
    return landmarks({
        11: (x, y), 13: (105, 200), 15: (105, 250),
        23: (x + 80, y + 20), 25: (x + 140, y + 35), 27: (x + 200, y + 50)
    })


def lunge(front_knee):
    # 前腿屈膝，后腿向后伸展。前后腿角度不同，躯干保持竖直。
    points = squat(front_knee)
    x, y = points[23][1:3]
    back = math.radians(.8 * front_knee + 38)
    points[12] = [12, x - 5, y - 90, .99]
    points[24] = [24, x - 5, y, .99]
    points[26] = [26, x - 5, y + 70, .99]
    points[28] = [28, x - 5 - 70 * math.sin(back), y + 70 - 70 * math.cos(back), .99]
    return points


def shoulder_press(elbow_angle):
    theta = math.radians(elbow_angle)
    x, y = 180 + 50 * math.sin(theta), 150 + 50 * math.cos(theta)
    return landmarks({11: (180, 150), 13: (x, y), 15: (x, y - 50), 23: (180, 230)})


def bicep_curl(elbow_angle):
    theta = math.radians(elbow_angle)
    wrist = (140 + 50 * math.sin(theta), 185 - 50 * math.cos(theta))
    return landmarks({11: (140, 120), 13: (140, 185), 15: wrist, 23: (140, 200)})


def jumping_jack(arm_angle):
    theta = math.radians(arm_angle)
    reach = 100 * math.sin(theta)
    height = 120 + 100 * math.cos(theta)
    half_stance = 20 + .2 * arm_angle
    return landmarks({
        11: (125, 120), 12: (175, 120), 15: (125 - reach, height), 16: (175 + reach, height),
        23: (125, 200), 24: (175, 200), 27: (150 - half_stance, 300), 28: (150 + half_stance, 300)
    })


# 各动作的关键角度从起点到峰值，再按相反顺序返回。
MOVEMENTS = {
    "squat": (squat, "left_knee", [175, 140, 120, 90]),
    "pushup": (pushup, "left_elbow", [170, 140, 120, 90]),
    "lunge": (lunge, "left_knee", [170, 140, 120, 90]),
    "shoulder_press": (shoulder_press, "left_elbow", [90, 120, 140, 165]),
    "bicep_curl": (bicep_curl, "left_elbow", [170, 140, 95, 60]),
    "jumping_jack": (jumping_jack, "arm_open", [10, 60, 110, 170]),
}


def plank():
    return landmarks({
        11: (80, 130), 13: (80, 185), 15: (30, 185),
        23: (160, 142), 25: (220, 151), 27: (280, 160)
    })


class ScoringPipelineTests(unittest.TestCase):
    def setUp(self):
        # 跳过 MediaPipe 模型加载，保留图像解码、关节计算、周期识别和汇总。
        self.enterContext(patch.object(PoseDetector, "__init__", return_value=None))
        self.enterContext(patch.object(PoseDetector, "close"))
        # 直接替换函数，避免 mock 的调用历史保留整段视频的解码图像。
        self.enterContext(patch.object(PoseDetector, "find_pose", lambda detector, img, draw=True: img))
        self.enterContext(patch.object(PoseDetector, "find_position", lambda detector, img, draw=True: self.pose))
        self.files = FileAnalyzer()

    def image(self, pose, exercise="squat"):
        self.pose = pose
        return self.files.analyze_image(PNG, exercise)

    def video(self, poses, exercise="squat", fps=FPS):
        # 关节序列随解码帧推进。若业务代码跳过一帧，其坐标也应随之跳过。
        source = iter(poses)

        def read():
            pose = next(source, None)
            if pose is None:
                return False, None
            self.pose = pose
            return True, FRAME.copy()

        # 用内存序列替换容器读写，避免依赖系统视频编码器或任何本地媒体。
        with patch("file_analyzer.tempfile"), patch("file_analyzer.os"), patch("cv2.VideoCapture") as capture:
            stream = capture.return_value
            stream.isOpened.return_value = True
            properties = {cv2.CAP_PROP_FRAME_COUNT: len(poses), cv2.CAP_PROP_FPS: fps}
            stream.get.side_effect = lambda prop: properties.get(prop, 0)
            stream.read.side_effect = read
            result = self.files.analyze_video(b"synthetic-video", exercise)
            stream.release.assert_called_once()
            return result

    def realtime(self, poses, exercise="squat", fps=FPS):
        analyzer = api.create_exercise_analyzer(exercise)
        frames = []
        try:
            for index, pose in enumerate(poses):
                self.pose = pose
                frames.append(api._analyze_camera_frame(
                    analyzer, exercise, RGBA, rgba_size=(320, 320),
                    preview=False, timestamp=index / fps,
                ))
            return frames
        finally:
            analyzer.detector.close()

    def assert_same_summary(self, video, live):
        self.assertTrue(video["success"], video.get("error"))
        self.assertIsNotNone(live["summary"])
        for key in ("final_count", "duration_seconds", "avg_score", "min_score",
                    "max_score", "detailed_scores_avg"):
            self.assertEqual(video["summary"][key], live["summary"][key], key)

    def test_photos_reject_start_only_and_score_observable_pose_at_peak(self):
        for name, (build_pose, joint, angles) in MOVEMENTS.items():
            with self.subTest(exercise=name):
                start = self.image(build_pose(angles[0]), name)
                self.assertFalse(start["success"])
                self.assertTrue(start["error"])
                image = self.image(build_pose(angles[-1]), name)
                self.assertTrue(image["success"], image.get("error"))
                self.assertEqual(image["score_basis"], "pose")
                self.assertEqual(image["count"], 0)
                self.assertAlmostEqual(image["angles"][joint], angles[-1], delta=.1)
                self.assertGreater(image["score"], 0)
                self.assertLessEqual(image["score"], 100)
                details = image["detailed_scores"]
                self.assertIn("angle", details)
                self.assertNotIn("speed", details)
                self.assertNotIn("amplitude", details)
                if name != "jumping_jack":
                    self.assertNotIn("symmetry", details)

    def test_dynamic_movements_require_return_and_share_video_camera_scores(self):
        for name, (build_pose, joint, outbound) in MOVEMENTS.items():
            with self.subTest(exercise=name):
                sequence = outbound + outbound[-2::-1]
                poses = [build_pose(angle) for angle in sequence]
                live = self.realtime(poses, name)
                self.assertTrue(all(frame["pose_detected"] for frame in live))
                self.assertEqual([frame["angles"][joint] for frame in live], sequence)
                self.assertTrue(all(frame["summary"] is None for frame in live[:-1]))
                self.assert_same_summary(self.video(poses, name), live[-1])
                summary = live[-1]["summary"]
                self.assertEqual(summary["score_basis"], "repetitions")
                self.assertEqual(summary["final_count"], 1)
                self.assertGreater(summary["avg_score"], 0)
                self.assertLessEqual(summary["avg_score"], 100)
                for value in summary["detailed_scores_avg"].values():
                    self.assertTrue(0 <= value <= 100)

    def test_target_pose_scores_above_partial_motion(self):
        self.assertGreater(self.image(squat(95))["score"], self.image(squat(130))["score"])
        self.assertGreater(self.image(bicep_curl(60), "bicep_curl")["score"],
                           self.image(bicep_curl(105), "bicep_curl")["score"])
        self.assertGreater(self.image(shoulder_press(165), "shoulder_press")["score"],
                           self.image(shoulder_press(125), "shoulder_press")["score"])

    def test_lunge_measures_torso_separately_from_knees(self):
        image = self.image(lunge(90), "lunge")
        angles = image["angles"]
        self.assertAlmostEqual(angles["torso"], 180, delta=.1)
        self.assertAlmostEqual(angles["right_knee"], 110, delta=.1)
        self.assertFalse(self.image(lunge(90), "squat")["success"])

    def test_jumping_jack_requires_both_arms_and_feet(self):
        sequence = [jumping_jack(a) for a in (10, 60, 110, 170, 110, 60, 10)]
        self.assertIn("symmetry", self.image(sequence[3], "jumping_jack")["detailed_scores"])
        missing_wrist = jumping_jack(170)
        missing_wrist[15][3] = .1
        self.assertFalse(self.image(missing_wrist, "jumping_jack")["success"])
        for pose in sequence:
            pose[27:29] = sequence[0][27:29]
        self.assertFalse(self.video(sequence, "jumping_jack")["success"])

    def test_unreliable_knee_does_not_create_a_squat_score(self):
        points = squat(90)
        points[25][3] = .1
        self.assertFalse(self.image(points)["success"])

    def test_out_of_frame_ankle_breaks_a_repetition_and_gives_specific_guidance(self):
        poses = [squat(a) for a in (170, 145, 120, 95, 90, 105, 125, 145, 170)]
        poses[3][27][2:] = [325, 0.]
        frames = self.realtime(poses, fps=8)
        self.assertEqual(frames[3]["capture_quality"], {
            "visible": 3, "required": 4, "missing": ["脚踝"], "reason": "out_of_frame",
        })
        self.assertIn("脚踝入镜", frames[3]["capture_hint"])
        self.assertIsNone(frames[-1]["summary"])

    def test_adaptive_resolution_change_keeps_a_continuous_trajectory(self):
        analyzer = self.files.analyzer_factories["squat"]()
        for i, angle in enumerate((170, 130, 90, 125, 170)):
            side = 384 if i < 2 else 320
            self.pose = squat(angle)
            for point in self.pose:
                for axis in (1, 2):
                    point[axis] = (210 + point[axis] * .25) * side / 320
            frame = np.zeros((side, side, 3), dtype=np.uint8)
            result = analyzer.analyze(frame, draw=False, timestamp=i*.3)
            self.assertTrue(result["pose_detected"])
        self.assertEqual(result["count"], 1)

    def test_low_frame_rate_video_keeps_observed_jump_peaks(self):
        # 9 fps，每 6 帧一个周期。隔帧抽样会丢掉全部 41 个位于奇数帧的峰值。
        angles = [10, 60, 120, 170, 120, 60] * 41 + [10]
        video = self.video([jumping_jack(a) for a in angles], "jumping_jack", fps=9)
        self.assertTrue(video["success"], video.get("error"))
        self.assertEqual(video["summary"]["frame_interval"], 1)
        self.assertEqual(video["summary"]["final_count"], 41)

    def test_subsampled_video_keeps_return_in_last_frame(self):
        # 242 帧时每隔一帧分析，唯一回到起点的第 241 号帧在常规抽样之外。
        angles = [170] * 211 + [a for a in (150, 125, 100, 90, 110, 140) for _ in range(5)] + [170]
        poses = [squat(a) for a in angles]
        video = self.video(poses, fps=30)
        self.assertTrue(video["success"], video.get("error"))
        self.assertEqual(video["summary"]["final_count"], 1)
        self.assert_same_summary(video, self.realtime(poses, fps=30)[-1])

    def test_video_and_camera_average_completed_cycles_equally(self):
        # 首次 1.5 秒，第二次 1 秒。先站立等待，最后一次下蹲没有起身。
        angles = [170, 170, 140, 120, 90, 120, 140, 170, 120, 98, 120, 170, 120, 90]
        poses = [squat(angle) for angle in angles]
        live = self.realtime(poses)
        self.assertTrue(all(frame["summary"] is None for frame in live[:7]))
        self.assertEqual(live[7]["summary"]["final_count"], 1)
        self.assertEqual(live[7]["summary"]["duration_seconds"], 1.5)
        self.assertEqual(live[-1]["summary"], live[11]["summary"])
        self.assert_same_summary(self.video(poses), live[-1])
        summary = live[-1]["summary"]
        self.assertEqual(summary["final_count"], 2)
        self.assertEqual(summary["duration_seconds"], 2.5)
        self.assertLess(summary["min_score"], summary["max_score"])
        self.assertAlmostEqual(summary["avg_score"], (summary["min_score"] + summary["max_score"]) / 2, delta=.01)
        self.assertIn("amplitude", summary["detailed_scores_avg"])
        self.assertIn("speed", summary["detailed_scores_avg"])

    def test_unfinished_or_interrupted_squat_has_no_result(self):
        for angles in ([170, 120, 90, 120], [170, 120, 90, None, 120, 170]):
            with self.subTest(angles=angles):
                poses = [squat(angle) if angle else [] for angle in angles]
                self.assertFalse(self.video(poses)["success"])
                self.assertTrue(all(frame["summary"] is None for frame in self.realtime(poses)))

    def test_plank_counts_elapsed_seconds_instead_of_frames(self):
        poses = [plank() for _ in range(7)]
        live = self.realtime(poses, "plank")
        self.assertTrue(all(frame["summary"] is None for frame in live[:4]))
        self.assertFalse(self.video(poses[:4], "plank")["success"])
        self.assert_same_summary(self.video(poses, "plank"), live[-1])
        self.assertEqual(live[-1]["summary"]["final_count"], 1)
        self.assertEqual(live[-1]["summary"]["duration_seconds"], 1.5)

    def test_lying_flat_or_standing_does_not_count_as_plank(self):
        lying = landmarks({
            11: (80, 140), 13: (130, 140), 15: (175, 140),
            23: (160, 140), 25: (220, 140), 27: (280, 140)
        })
        standing = squat(179)
        standing[13] = [13, 210, 100, .99]  # 直立时肘也在肩下，仍需检查身体方向。
        for label, pose in (("平躺", lying), ("直立", standing)):
            with self.subTest(posture=label):
                self.assertFalse(self.image(pose, "plank")["success"])
                self.assertFalse(self.video([pose] * 7, "plank")["success"])
                self.assertTrue(all(frame["summary"] is None for frame in self.realtime([pose] * 7, "plank")))


if __name__ == "__main__":
    unittest.main()
