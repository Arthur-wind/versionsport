"""Use generated I420 frames and deterministic pose tracks, without a real camera."""
import asyncio
from datetime import datetime, timedelta, timezone
import json
from unittest import TestCase
from unittest.mock import AsyncMock, patch

from follow_frames import FollowStream, HEADER, decode_header
from test_workout_records import api
from test_scoring_pipeline import squat, plank
from vision_core import PoseDetector


def packet(seq, ms, work=False, plan=5, group=0):
    header = HEADER.pack(b"VSF1", 96, 64, seq, ms, plan, group, int(work), 0)
    return header + bytes([80]) * (96 * 64) + bytes([128]) * (96 * 32)


class StreamTests(TestCase):
    def setUp(self):
        self.enterContext(patch.object(PoseDetector, "__init__", return_value=None))
        self.enterContext(patch.object(PoseDetector, "close", return_value=None))
        self.enterContext(patch.object(PoseDetector, "find_pose", lambda self, frame, draw: frame))
        self.positions = self.enterContext(patch.object(PoseDetector, "find_position"))
        self.positions.return_value = squat(170)

    def stream(self, kind="squat", seconds=5):
        return FollowStream(api.FOLLOW_SIGNING_KEY, 7, kind, api.create_exercise_analyzer(kind),
                            lambda *args: seconds)

    def test_early_work_bad_size_order_and_mixed_sets_rejected(self):
        for data in (b"", packet(1, 0)[:-1], packet(1, 0) + b"x", packet(0, 0),
                     packet(1, 0, group=160), packet(1, 0, work=2)):
            with self.assertRaises(ValueError):
                decode_header(data)
        stream = self.stream()
        for i in (1, 2):
            self.assertFalse(stream.process(packet(i, i * 100))["stable"])
        for data in (packet(3, 300, True), packet(3, 200), packet(2, 300),
                     packet(3, 300, group=1), packet(3, 300, plan=4)):
            with self.assertRaises(ValueError):
                stream.process(data)
        self.assertTrue(stream.process(packet(3, 300))["stable"])
        with self.assertRaises(ValueError):
            stream.process(packet(4, 1800, True))

    def test_calibration_expires_when_the_person_leaves_the_frame(self):
        stream = self.stream()
        self.positions.side_effect = [squat(170)] * 3 + [[]] + [squat(170)] * 4
        results = [stream.process(packet(i, 100*i)) for i in range(1, 5)]
        self.assertTrue(results[2]["stable"])
        self.assertFalse(results[3]["stable"])
        self.assertEqual(results[3]["capture_quality"]["reason"], "no_person")
        with self.assertRaises(ValueError):
            stream.process(packet(5, 500, True))
        fresh = [stream.process(packet(i, 100*i))["stable"] for i in range(5, 8)]
        self.assertEqual(fresh, [False, False, True])
        self.assertTrue(stream.process(packet(8, 800, True))["work"])

    def test_calibration_excluded_and_plank_duration_bounded(self):
        stream = self.stream("plank", seconds=2)
        self.positions.return_value = plank()
        for i in range(1, 7):
            result = stream.process(packet(i, 400*i))
            self.assertIsNone(result["receipt"])
            self.assertIsNone(result["summary"])
        self.assertTrue(result["stable"])
        for i in range(7, 11):
            result = stream.process(packet(i, 400*i, True))
        self.assertEqual(result["summary"]["final_count"], 1)
        self.assertEqual(result["summary"]["duration_seconds"], 1.2)
        self.assertTrue(result["receipt"])
        with self.assertRaises(ValueError):
            stream.process(packet(11, 4500, False))
        with self.assertRaises(ValueError):
            stream.process(packet(12, 5500, True))

    def test_websocket_issues_one_signed_result_per_completed_repetition(self):
        ws = AsyncMock()
        ws.headers = {"authorization": "Bearer simulated"}
        user = {"user_id": 7, "expires_at": datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=1)}
        self.enterContext(patch.object(api, "_get_app_session", return_value=user))
        read = self.enterContext(patch.object(api, "_follow_group_duration", return_value=5))
        self.positions.side_effect = [squat(a) for a in (170, 170, 170, 170, 130, 90, 125, 170)]
        ws.receive.side_effect = [{"type": "websocket.receive", "bytes": packet(i, 250*i, i > 3)}
                                  for i in range(1, 9)] + [{"type": "websocket.disconnect"}]
        asyncio.run(api.websocket_follow(ws, "signed-test", "squat"))
        read.assert_called_once_with(7, 5, 0, "squat")
        results = [call.args[0] for call in ws.send_json.await_args_list]
        self.assertEqual([r["seq"] for r in results], list(range(1, 9)))
        self.assertTrue(all(not r["receipt"] for r in results[:-1]))
        self.assertTrue(results[2]["stable"])
        self.assertEqual(results[2]["capture_quality"], {
            "visible": 4, "required": 4, "missing": [], "reason": "clear",
        })
        self.assertEqual(results[-1]["summary"]["final_count"], 1)
        self.assertFalse(any("angles" in r or "processed_image" in r for r in results))
        json.dumps(results, allow_nan=False)
        items = api._normalize_training_plan_items([{"exercise_type": "squat", "duration_seconds": 5}])
        verified = api.verify_follow(api.FOLLOW_SIGNING_KEY, 7, 5, items, [results[-1]["receipt"]])
        self.assertEqual(verified["items"][0]["count"], 1)
        self.assertNotIn((7, "signed-test"), api.active_sessions)
