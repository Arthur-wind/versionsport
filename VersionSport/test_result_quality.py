"""成绩不能只靠前端过滤。所有请求均使用内存图像和替身存储。"""
import asyncio
import json
from io import BytesIO
from unittest import TestCase
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

from fastapi import UploadFile

from test_entry_contract import api, packet, squat, track
import test_workout_records
from follow_scores import credited_centiseconds, issue_receipt, verify_follow
from live_scores import forget_previous
from vision_core import PoseDetector


class SettlementTests(TestCase):
    def upload(self, quality):
        result = {"success": True, "summary": {"avg_score": 96, "final_count": 5,
                                                "duration_seconds": 5.5}, "result_quality": quality}
        with patch.object(api.file_analyzer, "analyze_video", return_value=result), \
                patch.object(api, "generate_ai_feedback", return_value="") as coach, \
                patch.object(api, "save_exercise_record", return_value=True) as write:
            response = asyncio.run(api.analyze_video_file(
                "squat", False, 7, "test", UploadFile(BytesIO(b"fake"), filename="clip.mp4"), None))
        return json.loads(response.body), write, coach

    def test_no_automatic_high_scores(self):
        for status in ("review", "unavailable"):
            with self.subTest(status=status):
                result, write, coach = self.upload({"status": status, "reasons": ["occlusion"]})
                self.assertFalse(result["record_saved"])
                write.assert_not_called()
                coach.assert_not_called()

    def test_verified_upload_uses_whole_seconds(self):
        result, write, _ = self.upload({"status": "trusted"})
        self.assertTrue(result["record_saved"])
        self.assertEqual(write.call_args.kwargs["duration"], 6)

    def test_client_cannot_supply_an_unverified_score(self):
        with patch.object(api, "save_exercise_record", return_value=True) as write:
            response = asyncio.run(api.save_exercise_record_endpoint("squat", 100, 9, 15, "", "self-report", 7))
            self.assertFalse(json.loads(response.body)["success"])
            write.assert_not_called()

    def test_plank_rounding_does_not_credit_a_phantom_second(self):
        summary = dict(score_basis="hold", final_count=1, duration_seconds=2.0, avg_score=92)
        self.assertEqual(credited_centiseconds("plank", summary), 199)
        token = issue_receipt(b"test", 1, 3, 0, "plank", "b" * 24, summary)
        result = verify_follow(b"test", 1, 3, [dict(exercise_type="plank", sets=[dict(duration_seconds=2)])],
                               [token])
        self.assertEqual(result["items"][0]["count"], 1)


class ReceiptStorageTests(TestCase):
    def setUp(self):
        # 使用历史、统计回归的同一套内存数据库和拒绝外部连接的替身。
        fixture = test_workout_records.WorkoutTests()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.db = fixture.db
        self.addCleanup(forget_previous, 1, "live-test")
        self.enterContext(patch.object(PoseDetector, "__init__", return_value=None))
        self.enterContext(patch.object(PoseDetector, "close", return_value=None))
        self.enterContext(patch.object(PoseDetector, "find_pose", lambda _, image, draw: image))
        self.enterContext(patch.object(api, "_get_app_session", return_value={
            "user_id": 1, "expires_at": datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=1)}))

    def use_camera(self, *, confirm=True, legacy=False, lost=0, close_code=1000, step=150):
        rows = track([squat(a) for a in (170, 130, 90, 125, 170)] + [[]] * lost, step=step)
        frames = [packet(row, 372, settle=not legacy and i == 0) for i, row in enumerate(rows)]
        if confirm:
            frames.append(json.dumps(dict(type="finish", capture_ms=372 + rows[-1][0])))
        ws = AsyncMock()
        ws.headers = {"authorization": "Bearer simulated"}
        ws.receive_text.side_effect = [*frames, api.WebSocketDisconnect(code=close_code)]
        with patch.object(PoseDetector, "find_position", side_effect=[p for _, _, p in rows]):
            asyncio.run(api.websocket_analyze(ws, "live-test", "squat"))
        return ws.send_json.await_args.args[0]

    def submit(self, result, **changes):
        summary = result["summary"]
        args = dict(exercise_type="squat", score=summary["avg_score"], count=summary["final_count"],
                    duration=result["record_seconds"], feedback="", client_record_key="live-test", user_id=1,
                    score_receipt=result.get("score_receipt"))
        response = asyncio.run(api.save_exercise_record_endpoint(**{**args, **changes}))
        return json.loads(response.body)["success"]

    def records(self):
        return list(self.db.execute("SELECT user_id,score,count,duration FROM exercise_records"))

    def test_only_final_confirmed_values_persist_and_retries_are_idempotent(self):
        result = self.use_camera()
        self.assertTrue(result["score_receipt"])
        for change in (dict(user_id=2), dict(exercise_type="plank"), dict(count=2),
                       dict(duration=99), dict(score=100), dict(client_record_key="second"),
                       dict(score_receipt=result["score_receipt"] + "a"), dict(score_receipt=None)):
            self.assertFalse(self.submit(result, **change))
        with patch("live_scores.time.time", return_value=10**10):
            self.assertFalse(self.submit(result))
        self.assertFalse(self.records())
        self.assertTrue(self.submit(result))
        self.assertTrue(self.submit(result))
        self.assertEqual(self.records(), [dict(user_id=1, score=result["summary"]["avg_score"], count=1, duration=1)])

    def test_legacy_cache_needs_clean_close_and_matching_session(self):
        result = self.use_camera(legacy=True, confirm=False, close_code=1006)
        self.assertFalse(self.submit(result))
        result = self.use_camera(legacy=True, confirm=False)
        self.assertFalse(self.submit(result, count=8))
        self.assertTrue(self.submit(result))
        self.assertEqual(len(self.records()), 1)

    def test_unconfirmed_or_lost_or_too_slow_never_persists(self):
        for case in (dict(confirm=False), dict(lost=12), dict(step=350), dict(lost=12, legacy=True, confirm=False)):
            with self.subTest(case=case):
                result = self.use_camera(**case)
                self.assertIsNotNone(result["summary"])
                self.assertFalse(result.get("score_receipt"))
                self.assertFalse(self.submit(result))
        self.assertFalse(self.records())
