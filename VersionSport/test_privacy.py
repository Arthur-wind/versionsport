"""Isolated account/consent regression cases. No service or real profile is needed."""
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import MagicMock, patch

from fastapi import FastAPI, HTTPException
from privacy import CloseAccount, erase_owned_files, record_cards, register_privacy_routes, remove_session

with patch("dotenv.load_dotenv", return_value=False):
    import api_server as api


class PrivacyTests(TestCase):
    def setUp(self):
        self.enterContext(patch("mysql.connector.connect", side_effect=AssertionError("external database")))
        self.enterContext(patch("mysql.connector.pooling.MySQLConnectionPool", side_effect=AssertionError("external pool")))
        self.folder = Path(self.enterContext(TemporaryDirectory()))
        self.db = MagicMock()
        self.cursor = self.db.cursor.return_value.__enter__.return_value
        self.exchange = MagicMock()
        app = FastAPI()
        register_privacy_routes(app, lambda: self.db, lambda: 12, api.EXERCISE_LABELS,
                                api._normalize_duration_seconds, api._build_history_summary,
                                api._verify_password, self.exchange, self.folder)
        self.routes = {r.path: r.endpoint for r in app.routes}

    def test_no_cloud_without_explicit_opt_in(self):
        self.enterContext(patch.object(api, "AI_API_KEY", "example"))
        self.enterContext(patch.object(api, "AI_API_BASE_URL", "https://example.invalid"))
        self.enterContext(patch.object(api.coach_local, "complete", return_value=None))
        send = self.enterContext(patch.object(api, "_call_external_ai", side_effect=AssertionError("unexpected call")))
        count = self.enterContext(patch.object(api, "_update_ai_quota",
                                                return_value=(api._build_ai_quota("normal", 0), False)))
        for data in ({}, {"allow_cloud": False}, {"allow_cloud": "false"}):
            api._run_ai_coach_chat(12, {"question": "深蹲怎么练？", **data})
            count.assert_called_with(12, reserve=None)
        api.generate_ai_feedback("squat", {"score": 75, "detailed_scores": {}})
        self.assertNotIn("private", api._build_basic_profile_context(
            user_profile={"id": 12, "username": "private", "weight_kg": 70}))
        send.assert_not_called()

    def test_failed_read_does_not_wipe_checkin_or_display_zero(self):
        self.enterContext(patch.object(api, "_fetch_exercise_rows", return_value=None))
        self.enterContext(patch.object(api, "ensure_daily_checkin_table", return_value=True))
        with self.assertRaises(HTTPException) as exc:
            api.get_user_history_summary(12)
        self.assertEqual(exc.exception.status_code, 503)
        self.assertFalse(api.sync_today_checkin_snapshot(12))

    def test_wechat_closure_verifies_same_identity_and_admin_block(self):
        close = self.routes["/user/privacy/close-account"]
        self.exchange.return_value = {"success": True, "openid": "wechat-12"}
        data = CloseAccount(confirm=True, code="fresh")
        user = {"login_type": "wechat", "wechat_openid": "wechat-12", "role": "normal"}
        for override in ({"wechat_openid": "another"}, {"role": "admin"}):
            self.cursor.fetchone.return_value = {**user, **override}
            with self.assertRaises(HTTPException) as exc:
                close(data, uid=12)
            self.assertEqual(exc.exception.status_code, 403)
        self.db.commit.assert_not_called()
        self.assertFalse(any("DELETE" in call.args[0] for call in self.cursor.execute.call_args_list))
        self.cursor.fetchone.return_value = user
        self.assertTrue(close(data, uid=12)["success"])
        self.cursor.execute.assert_called_with("DELETE FROM users WHERE id=%s", (12,))
        self.db.commit.assert_called_once()

    def test_password_recheck_and_confirmation(self):
        close = self.routes["/user/privacy/close-account"]
        self.cursor.fetchone.return_value = {"login_type": "account", "role": "normal",
                                             "password": api._hash_password("test-pass")}
        for data in (CloseAccount(confirm=False, password="test-pass"), CloseAccount(confirm=True, password="wrong")):
            with self.assertRaises(HTTPException):
                close(data, uid=12)
        self.db.commit.assert_not_called()
        self.assertTrue(close(CloseAccount(confirm=True, password="test-pass"), uid=12)["success"])
        self.exchange.assert_not_called()

    def test_avatar_chat_and_nested_materials_are_scoped(self):
        owned = []
        for directory, prefix in (("avatars", "user"), ("coach_media", "chat"),
                                  ("coach_applications/user_12", "application")):
            folder = self.folder / directory
            folder.mkdir(parents=True)
            path = folder / (prefix + "_12_" + "a" * 32 + ".png")
            path.touch()
            owned.append(path)
        other = self.folder / "avatars" / ("user_123_" + "b" * 32 + ".png")
        other.touch()
        self.assertTrue(erase_owned_files(self.folder, 12))
        self.assertTrue(other.exists())
        self.assertFalse(any(path.exists() for path in owned))
        unknown = self.folder / "coach_applications/user_12/note.txt"
        unknown.parent.mkdir(exist_ok=True)
        unknown.touch()
        self.assertFalse(erase_owned_files(self.folder, 12))
        self.assertTrue(unknown.exists())

    def test_delete_full_plan_updates_snapshot_and_keeps_other_session(self):
        now = datetime(2026, 1, 2, 15)
        base = dict(created_at=now, exercise_type="squat", duration=60, score=80, plan_id=33)
        rows = [dict(base, id=3), dict(base, id=2, record_source="plan", score=None),
                dict(base, id=1, plan_id=None)]
        cards = record_cards(rows, api.EXERCISE_LABELS, api._normalize_duration_seconds)
        self.assertEqual([(c["size"], c["duration_seconds"]) for c in cards], [(2, 120), (1, 60)])
        self.cursor.fetchone.return_value = {"day": now.date()}
        self.cursor.fetchall.return_value = rows
        with self.assertRaises(HTTPException) as exc:
            remove_session(self.cursor, 12, 3, 1, api._build_history_summary)
        self.assertEqual(exc.exception.status_code, 409)
        self.assertEqual(remove_session(self.cursor, 12, 3, 2, api._build_history_summary), 2)
        delete, update = self.cursor.execute.call_args_list[-2:]
        self.assertEqual(delete.args[1], (12, 3, 2))
        self.assertEqual(update.args[1][:3], (1, 60, 80))
        self.assertEqual(update.args[1][-2:], (12, now.date()))
