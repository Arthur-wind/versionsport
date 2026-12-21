"""不访问服务或用户数据。测试时间轴、防抖、遮挡和端到端评分传递。"""

import asyncio
import base64
from datetime import datetime, timedelta, timezone
import json
import unittest
from unittest.mock import AsyncMock, patch

import api_server as api
from motion_scoring import Observation, Repetitions
from test_scoring_pipeline import plank, squat
from vision_core import PoseDetector


def cycle(angles, step=.3, repetitions=None):
    reps = repetitions or Repetitions("squat")
    for i, angle in enumerate(angles):
        reps.observe(Observation(angle, {"angle": 90}, {}, "测试"), step * i)
    return reps.summary.result()


class TimeSeriesTests(unittest.TestCase):
    def test_waiting_and_single_frame_spikes_do_not_change_rep_scores(self):
        movement = [170, 130, 92, 125, 170]
        rested = [170] * 20 + movement + [170] * 10
        self.assertEqual(cycle(movement), cycle(rested))
        self.assertIsNone(cycle([170, 80, 170]))
        # 浅蹲过程中一帧误识别到深蹲底部，不能使本次动作达标。
        self.assertIsNone(cycle([170]*4 + [140]*4 + [125]*4 + [75] + [125]*4 + [140]*4 + [170], .04))

    def test_same_trajectory_different_sample_rates(self):
        sparse = [170, 130, 92, 125, 170]
        dense = [170, 150, 130, 111, 92, 109, 125, 148, 170]
        self.assertEqual(cycle(sparse, .4), cycle(dense, .2))
        self.assertLess(cycle(sparse, .16)["avg_score"], cycle(sparse, .4)["avg_score"])

    def test_no_count_across_tracking_gaps_or_swapped_sides(self):
        self.assertIsNone(cycle([170, 130, 90, 125, 170], 2))
        for times, sides in [
            ([0, .3, .6, .3, 1.2], [0] * 5),
            ([0, .3, .6, .9, 1.2], [0, 0, 1, 1, 1]),
        ]:
            reps = Repetitions("squat")
            for angle, t, side in zip([170, 130, 90, 125, 170], times, sides):
                reps.observe(Observation(angle, {"angle": 80}, {}, "测试", sides=frozenset([side])), t)
            self.assertIsNone(reps.summary.result())

    def test_alignment_during_return_affects_score(self):
        def perform(alignment):
            reps = Repetitions("pushup")
            for i, angle in enumerate([170, 130, 90, 125, 170]):
                value = alignment if i == 3 else 100
                reps.observe(Observation(angle, {"angle": 100, "alignment": value}, {}, "测试"), .4*i)
            return reps.summary.result()["avg_score"]
        self.assertLess(perform(20), perform(100))


class FrameStreamTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(PoseDetector, "__init__", return_value=None))
        self.enterContext(patch.object(PoseDetector, "close"))
        self.enterContext(patch.object(PoseDetector, "find_pose", side_effect=lambda img, draw: img))
        self.positions = self.enterContext(patch.object(PoseDetector, "find_position"))

    def frames(self, name, sequence, times):
        self.positions.side_effect = sequence
        exercise = api.create_exercise_analyzer(name)
        return [exercise.analyze(None, draw=False, timestamp=t) for t in times]

    def test_scale_and_mirror_preserve_symmetry_and_rep_score(self):
        poses = [squat(a) for a in [175, 140, 115, 90, 125, 140, 175]]
        for pose in poses:
            for k in [11, 23, 25, 27]:
                _, x, y, confidence = pose[k]
                pose[k+1] = [k+1, x + (27 if k == 25 else 12), y+8, confidence]
        def run():
            return self.frames("squat", poses, [i*.3 for i in range(len(poses))])[-1]["summary"]
        reference = run()
        self.assertIn("symmetry", reference["detailed_scores_avg"])
        for pose in poses:
            for p in pose:
                p[1], p[2] = 720 - p[1]*1.8, p[2]*1.8
        self.assertEqual(run(), reference)

    def test_plank_gaps_missing_pose_and_bad_posture_do_not_accrue_time(self):
        good = plank()
        sag = plank()
        sag[23][2] += 40
        frames = self.frames("plank", [good, good, sag, good, [], good, good, good],
                             [0, .5, 1, 1.5, 2, 2.5, 6, 6.5])
        self.assertEqual(frames[2]["stage"], "adjust")
        self.assertIn("偏低", frames[2]["feedback"])
        self.assertIsNone(frames[-2]["summary"])
        self.assertEqual(frames[-1]["summary"]["duration_seconds"], 1)

    def test_websocket_distinguishes_expiry_revocation_and_idle_timeout(self):
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        for seconds, side_effect, code in [
            (-1, None, 4401), (3600, ['{"type":"ping"}'], 4401), (3600, asyncio.TimeoutError, 1000),
        ]:
            with self.subTest(seconds=seconds, side_effect=side_effect):
                ws = AsyncMock()
                ws.headers = {"authorization": "Bearer simulated"}
                user = {"user_id": 97, "expires_at": now + timedelta(seconds=seconds)}
                ws.receive_text.side_effect = side_effect
                with patch.object(api, "_get_app_session", side_effect=[user, None]):
                    asyncio.run(api.websocket_analyze(ws, "expiry-test", "squat"))
                ws.close.assert_awaited_once_with(code=code)
                self.assertNotIn((97, "expiry-test"), api.active_sessions)

    def test_websocket_uses_capture_time_resets_and_releases_state(self):
        # 真正调用 WebSocket 路由，收发和身份查询留在内存中。测试不依赖处理耗时。
        ws = AsyncMock()
        ws.headers = {"authorization": "Bearer simulated"}
        user = {"user_id": 97, "expires_at": datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=1)}
        self.enterContext(patch.object(api, "_get_app_session", return_value=user))
        self.positions.side_effect = [squat(a) for a in [170, 130, 90, 125, 170, 170]]
        pixel = base64.b64encode(bytes(4)).decode()
        def frame(t):
            return json.dumps(dict(type="frame", data=pixel, encoding="rgba", width=1,
                                   height=1, capture_ms=t, preview=False))
        ws.receive_text.side_effect = [
            frame(-1), frame(0), frame(300), frame(600), frame(900), frame(1200),
            '{"type":"reset"}', frame(1500), api.WebSocketDisconnect(),
        ]
        asyncio.run(api.websocket_analyze(ws, "score-test", "squat"))
        events = [call.args[0] for call in ws.send_json.await_args_list]
        self.assertEqual(events[0]["type"], "error")
        self.assertEqual(events[5]["summary"]["duration_seconds"], 1.2)
        self.assertEqual(events[5]["summary"]["final_count"], 1)
        self.assertEqual(events[6]["type"], "reset_complete")
        self.assertIsNone(events[7]["summary"])
        self.assertNotIn((97, "score-test"), api.active_sessions)
        json.dumps(events, allow_nan=False)

    def test_websocket_switches_to_i420_and_rejects_corrupt_frames_before_analysis(self):
        ws = AsyncMock()
        ws.headers = {"authorization": "Bearer simulated"}
        session = {"user_id": 97, "expires_at": datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=1)}
        self.enterContext(patch.object(api, "_get_app_session", return_value=session))
        self.positions.side_effect = [squat(a) for a in [170, 130, 90, 125, 170]] + [[]]
        data = bytes([80]) * (96 * 64) + bytes([128]) * (96 * 32)

        def frame(ms, raw=data, width=96, height=64, encoding="i420"):
            return json.dumps(dict(type="frame", data=base64.b64encode(raw).decode(), encoding=encoding,
                                   width=width, height=height, capture_ms=ms, preview=False))

        ws.receive_text.side_effect = [
            frame(0, bytes(96 * 64 * 4), encoding="rgba"),
            frame(0), frame(None), frame(100, data[:-1]), frame(100, width=95), frame(100, height=True),
            frame(100, bytes(512 * 64 * 3 // 2), width=512),
            frame(300), frame(600), frame(900), frame(1200), frame(1500), api.WebSocketDisconnect(),
        ]
        asyncio.run(api.websocket_analyze(ws, "compact-test", "squat"))
        events = [call.args[0] for call in ws.send_json.await_args_list]
        self.assertTrue(events[0]["supports_i420"])
        self.assertEqual([e["type"] for e in events[1:7]], ["error"] * 6)
        results = [e for e in events if e["type"] == "analysis_result"]
        self.assertEqual([r["capture_ms"] for r in results], list(range(0, 1501, 300)))
        self.assertEqual(results[0]["capture_quality"]["visible"], 4)
        self.assertEqual(results[-1]["capture_quality"]["visible"], 0)
        self.assertEqual(results[-1]["summary"]["final_count"], 1)
        self.assertTrue(all("processed_image" not in r for r in results))
        self.assertEqual(self.positions.call_count, 6)
        json.dumps(events, allow_nan=False)
