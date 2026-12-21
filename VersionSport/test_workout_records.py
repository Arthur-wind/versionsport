"""Synthetic training records only. No environment file, live database or API calls."""

import asyncio
from datetime import date, datetime
from decimal import Decimal
import json
import sqlite3
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from energy import read_energy_day
from follow_scores import issue_receipt

with patch("dotenv.load_dotenv", return_value=False):
    import api_server as api


NOW = datetime(2025, 1, 4, 20)
DAY = NOW.date().isoformat()


def sql_value(value):
    if isinstance(value, datetime):
        return value.isoformat(" ")
    if isinstance(value, date):
        return value.isoformat()
    return value


class MemoryCursor(sqlite3.Cursor):
    """Run production selections and mutations, translating MySQL-only syntax."""

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()

    def execute(self, sql, args=()):
        if sql.startswith("SET SESSION time_zone"):
            return self
        sql = sql.replace("%s", "?").replace(" FOR UPDATE", "")
        sql = sql.replace("ON DUPLICATE KEY UPDATE id = id", "ON CONFLICT DO NOTHING")
        sql = sql.replace("DATE_SUB(NOW(), INTERVAL 7 DAY)", "DATE(CURDATE(), '-7 day')")
        sql = sql.replace("DATE_SUB(CURDATE(), INTERVAL 6 DAY)", "DATE(CURDATE(), '-6 day')")
        return super().execute(sql, tuple(map(sql_value, args)))


class MemoryConnection(sqlite3.Connection):
    def cursor(self, **kwargs):
        return super().cursor(factory=MemoryCursor)

    def is_connected(self):
        return True

    def close(self):
        # The fixture owns the only connection for the lifetime of one test.
        pass


def dictionary_row(cursor, values):
    row = {column[0]: value for column, value in zip(cursor.description, values)}
    if row.get("created_at"):
        row["created_at"] = datetime.fromisoformat(row["created_at"])
    return row


class WorkoutTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("mysql.connector.connect", side_effect=AssertionError("external database")))
        self.enterContext(patch("mysql.connector.pooling.MySQLConnectionPool", side_effect=AssertionError("external pool")))
        # The follow endpoint runs its transaction on a worker. Calls are awaited serially.
        db = self.db = sqlite3.connect(":memory:", factory=MemoryConnection, check_same_thread=False)
        self.addCleanup(sqlite3.Connection.close, db)
        db.row_factory = dictionary_row
        db.executescript("""
            CREATE TABLE users(id PRIMARY KEY, username, avatar_url, role, weight_kg);
            INSERT INTO users VALUES (1, 'test', '', 'normal', 60), (2, 'other', '', 'normal', 70);
            CREATE TABLE exercise_records(
                id INTEGER PRIMARY KEY, user_id, exercise_type, score, count, duration, video_path,
                image_path, feedback, client_record_key, record_source, weight_kg_snapshot, plan_id,
                created_at DEFAULT '2025-01-04 12:00:00', UNIQUE(user_id, client_record_key)
            );
            CREATE TABLE meal_entries(
                id INTEGER PRIMARY KEY, user_id, meal_date, meal_type, food_name, calories, quantity, unit,
                protein_g, carbs_g, fat_g
            );
            CREATE TABLE training_plans(
                id INTEGER PRIMARY KEY, user_id, title, coach_id, source_type, plan_date, items_json,
                status, completed_at, reward_granted, updated_at
            );
            CREATE TABLE training_plan_templates(id, owner_user_id, updated_at);
            CREATE TABLE training_plan_favorites(id, user_id, template_id, created_at);
        """)
        items = [{"exercise_type": name, "duration_seconds": 600} for name in ["squat", "pushup", "plank"]]
        db.execute("INSERT INTO training_plans(id, user_id, title, plan_date, status, items_json) "
                   "VALUES (5, 1, 'test plan', ?, 'pending', ?)", (DAY, json.dumps(items)))
        db.commit()
        self.enterContext(patch.multiple(
            api, get_db_connection=lambda: db, check_db_connection=lambda: True,
            ensure_training_plan_tables=lambda: True, ensure_user_profile_columns=lambda: True,
            get_user_profile=lambda uid: {"id": uid}, sync_today_checkin_snapshot=lambda *_: True,
            diary_date=lambda _: NOW.date(), _china_now=lambda: NOW,
        ))

    def energy(self):
        return read_energy_day(DAY, 1, lambda: self.db, api.EXERCISE_LABELS, api._normalize_duration_seconds)

    def summary(self):
        return api.get_user_history_summary(1)["summary"]

    def test_follow_requires_all_sets_and_saves_one_unscored_session(self):
        self.assertFalse(api.complete_training_plan(2, 5, follow_seconds=[600] * 3)["success"])
        for invalid in ([], [600, 600], [600, 599, 601], [600.0, 600, 600]):
            self.assertFalse(api.complete_training_plan(1, 5, follow_seconds=invalid)["success"])
        self.assertEqual(self.summary()["count"], 0)
        for expected in ("saved", "replayed"):
            result = api.complete_training_plan(1, 5, follow_seconds=[600] * 3)
            self.assertEqual(result["follow_status"], expected)
        summary = self.summary()
        self.assertEqual((summary["count"], summary["duration_seconds"], summary["avg_score"]), (1, 1800, None))
        self.assertEqual(self.db.execute("SELECT count(*) AS n FROM exercise_records WHERE record_source='follow'").fetchone()["n"], 3)
        self.db.execute("DELETE FROM exercise_records WHERE plan_id=5")
        self.assertEqual(api.complete_training_plan(1, 5, follow_seconds=[600] * 3)["code"], "already_completed")
        self.assertEqual(self.summary()["count"], 0)

    def test_non_vip_cannot_read_or_complete_generated_plan(self):
        self.db.execute("UPDATE training_plans SET source_type='vip_slim'")
        self.assertFalse(api.get_training_plan_home(1)["plans"])
        self.assertEqual(api.complete_training_plan(1, 5)["code"], "vip_required")
        self.assertEqual(api.complete_training_plan(1, 5, follow_seconds=[600] * 3)["code"], "vip_required")
        self.db.execute("UPDATE users SET role='vip' WHERE id=1")
        self.assertTrue(api.get_training_plan_home(1)["plans"])
        self.assertTrue(api.complete_training_plan(1, 5)["success"])
        self.assertEqual(api.complete_training_plan(1, 5, follow_seconds=[600] * 3)["code"], "already_completed")

    def test_ai_follow_checks_group_ownership_and_persists_only_signed_counts(self):
        self.assertEqual(api._follow_group_duration(1, 5, 2, 'plank'), 600)
        for uid, index, name in [(2, 0, 'squat'), (1, 1, 'squat'), (1, 3, 'plank')]:
            with self.assertRaises(ValueError):
                api._follow_group_duration(uid, 5, index, name)
        seen = issue_receipt(api.FOLLOW_SIGNING_KEY, 1, 5, 0, 'squat', 'trial', {
            'score_basis': 'repetitions', 'final_count': 3, 'duration_seconds': 6.4, 'avg_score': 84.5})
        self.assertTrue(seen)
        request = AsyncMock()
        def complete(**kwargs):
            request.json.return_value = dict(plan_id=5, seconds=[600] * 3, **kwargs)
            return asyncio.run(api.finish_follow_endpoint(request, user_id=1))
        with self.assertRaises(api.HTTPException) as invalid:
            complete(score=100)
        self.assertEqual(invalid.exception.status_code, 422)
        self.assertEqual(complete(receipts=[seen + 'x']).status_code, 422)
        self.assertEqual(self.summary()['count'], 0)
        result = json.loads(complete(receipts=[seen, seen]).body)
        self.assertEqual(result['analysis']['score'], 84.5)
        self.assertEqual(result['analysis']['scored_groups'], 1)
        self.assertEqual(json.loads(complete(receipts=[seen]).body)['follow_status'], 'replayed')
        rows = self.db.execute("SELECT score,count FROM exercise_records WHERE record_source='follow_ai' ORDER BY id").fetchall()
        self.assertEqual([(r['score'], r['count']) for r in rows], [(84.5, 3), (None, 0), (None, 0)])
        self.assertEqual(self.summary()['count'], 1)
        self.assertEqual(self.summary()['avg_score'], 84.5)

    def test_legacy_schema_allows_null_scores_without_rewriting_old_rows(self):
        connection = MagicMock()
        cursor = connection.cursor.return_value.__enter__.return_value
        for nullable in ["NO", "YES"]:
            cursor.reset_mock()
            cursor.fetchone.side_effect = [None, None, None, None, ("score", "decimal(7,3)", nullable)]
            with patch.object(api, "get_db_connection", return_value=connection):
                self.assertTrue(api.ensure_app_session_table())
            statements = [call.args[0] for call in cursor.execute.call_args_list]
            modifies = [sql for sql in statements if "MODIFY COLUMN" in sql]
            self.assertEqual(modifies, [] if nullable == "YES" else [
                "ALTER TABLE exercise_records MODIFY COLUMN score decimal(7,3) NULL DEFAULT NULL"
            ])
            self.assertFalse(any(sql.lstrip().startswith(("UPDATE", "DELETE")) for sql in statements))

    def test_photo_and_legacy_manual_scores_are_excluded(self):
        api.save_exercise_record(1, "squat", 86, 0, 0, record_source="photo")
        self.db.executescript("""
            INSERT INTO exercise_records(user_id, exercise_type, score, duration, image_path)
            VALUES (1,'squat',90,30,'old.jpg'),(1,'pushup',87,0,NULL);
        """)
        self.assertEqual(self.summary()["count"], 0)
        self.assertIsNone(self.summary()["avg_score"])
        self.assertEqual(self.energy()["exercises"], [])
        self.db.executescript("""
            INSERT INTO exercise_records(user_id, exercise_type, score, duration, feedback)
            VALUES (1,'squat',100,60,'[plan_completion]test'),(1,'plank',100,20,'[plan_completion]test');
        """)
        self.assertEqual(self.summary()["count"], 1)
        self.assertEqual(self.summary()["duration_seconds"], 80)
        self.assertIsNone(self.summary()["avg_score"])
        self.assertTrue(self.energy()["missing_record_weight"])
        self.assertIsNone(self.energy()["exercise_kcal"])
        self.assertEqual(api._build_student_summary(self.db.cursor(), 1), self.summary())
        self.assertTrue(all(row["score"] is None for row in api._build_recent_records(self.db.cursor(), 1)))
        self.assertIn("没有动作评分", api._build_user_training_context(1))

    def test_selected_real_records_replace_plan_duration_in_one_session(self):
        api.save_exercise_record(1, "squat", 70, 3, 120)
        api.save_exercise_record(1, "squat", 90, 4, 180, record_source="video")
        candidates = api.get_training_plan_home(1)["plans"][0]["matching_records"]
        self.assertEqual([c["id"] for c in candidates], [2, 1])
        request = AsyncMock()
        request.json.return_value = {"plan_id": 5}
        response = asyncio.run(api.complete_training_plan_endpoint(request, user_id=1))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(json.loads(response.body)["code"], "choose_training_records")
        request.json.return_value = {"plan_id": 5, "record_ids": [1, 2]}
        self.assertEqual(asyncio.run(api.complete_training_plan_endpoint(request, user_id=1)).status_code, 200)
        self.assertTrue(api.complete_training_plan(1, 5, [1, 2])["success"])
        self.assertEqual(self.summary(), {
            "count": 1, "duration_seconds": 1500, "duration_minutes": 25, "avg_score": 80, "scored_count": 2,
        })
        self.assertEqual(api.get_user_history_summary(1)["daily_score"][0]["session_count"], 1)
        self.assertEqual(self.energy()["exercise_kcal"], 48)
        self.assertEqual(self.energy()["exercises"][0]["sessions"], 1)
        self.assertIn("平均得分 80.0", api._build_user_training_context(1))
        self.assertEqual(self.db.execute("SELECT COUNT(*) AS n FROM exercise_records WHERE score IS NULL").fetchone()["n"], 2)

    def test_no_implicit_merge_and_no_foreign_stale_or_ineligible_records(self):
        api.save_exercise_record(1, "squat", 80, 3, 120)
        api.save_exercise_record(2, "squat", 75, 3, 120)
        api.save_exercise_record(1, "lunge", 75, 3, 120)
        api.save_exercise_record(1, "squat", 85, 4, 200)
        api.save_exercise_record(1, "squat", 85, 4, 200)
        self.db.execute("UPDATE exercise_records SET created_at = '2025-01-03 23:59:59' WHERE id=4")
        self.db.execute("UPDATE exercise_records SET plan_id = 7 WHERE id=5")
        self.db.commit()
        for invalid in [[2], [3], [4], [5], [True], [1, 1], ['1'], 1]:
            with self.subTest(invalid=invalid):
                self.assertFalse(api.complete_training_plan(1, 5, invalid)["success"])
        self.assertTrue(api.complete_training_plan(1, 5, [])["success"])
        self.assertEqual(self.summary()["count"], 4)
        self.assertEqual(self.summary()["duration_seconds"], 2240)

    def test_no_meals_is_distinct_from_zero_and_snapshot_is_immutable(self):
        api.save_exercise_record(1, "squat", 0, 2, 600, client_record_key="r")
        self.db.execute("UPDATE users SET weight_kg = 90 WHERE id = 1")
        api.save_exercise_record(1, "squat", 0, 2, 600, client_record_key="r")
        data = self.energy()
        self.assertEqual(data["exercise_kcal"], Decimal("20.0"))
        self.assertEqual(self.summary()["avg_score"], 0)
        self.assertFalse(data["has_meals"])
        self.assertEqual(data["meals"], [])
        self.assertIsNone(data["intake_kcal"])
        self.assertIsNone(data["net_kcal"])
        self.db.execute("INSERT INTO meal_entries(user_id, meal_date, calories) VALUES (1, ?, 0)", (DAY,))
        self.assertTrue(self.energy()["has_meals"])
        self.assertEqual(self.energy()["intake_kcal"], 0)
        self.db.execute("UPDATE users SET weight_kg = NULL")
        api.save_exercise_record(1, "plank", 90, 30, 30)
        self.db.execute("UPDATE users SET weight_kg = 85")
        self.assertIsNone(self.energy()["exercise_kcal"])
        self.assertFalse(self.energy()["missing_weight"])
        self.assertTrue(self.energy()["missing_record_weight"])

    def test_dashboard_sessions_and_user_statistics_use_the_same_scores(self):
        db = self.db
        db.create_function("CURDATE", 0, lambda: DAY)
        db.create_function("CONCAT", -1, lambda *args: "".join(map(str, args)))
        db.executescript("""
            CREATE TABLE admin_users(id);
            CREATE TABLE action_templates(id);
            ALTER TABLE users ADD COLUMN email;
            ALTER TABLE users ADD COLUMN phone;
            ALTER TABLE users ADD COLUMN gender;
            ALTER TABLE users ADD COLUMN height_cm;
            ALTER TABLE users ADD COLUMN age;
            ALTER TABLE users ADD COLUMN login_type;
            ALTER TABLE users ADD COLUMN created_at;
            ALTER TABLE users ADD COLUMN updated_at;
            INSERT INTO exercise_records(user_id, exercise_type, score, duration, feedback)
            VALUES (1,'squat',100,60,'[plan_completion]test'),(1,'plank',100,20,'[plan_completion]test');
        """)
        api.save_exercise_record(2, "squat", 95, 0, 0, record_source="photo")
        api.save_exercise_record(1, "squat", 70, 2, 60)
        self.assertTrue(api.complete_training_plan(1, 5, [4])["success"])
        self.enterContext(patch.multiple(
            api.admin_features, get_db_connection=lambda: db, check_db_connection=lambda: True,
            _authorized_session=lambda _: {"admin_id": 1}, wechat_ready=lambda: False,
        ))
        endpoints = {route.path: route.endpoint for route in api.app.routes if "GET" in getattr(route, "methods", [])}
        dashboard = asyncio.run(endpoints["/admin/stats/overview"](None))
        self.assertEqual(dashboard["overview"]["total_records"], 2)
        self.assertEqual(dashboard["overview"]["active_users_today"], 1)
        self.assertEqual(dashboard["overview"]["avg_score"], self.summary()["avg_score"])
        self.assertEqual(dashboard["daily_records"][0]["total_records"], 2)
        self.assertEqual(dashboard["daily_records"][0]["avg_score"], 70)
        self.assertEqual({r["score"] for r in dashboard["recent_records"]}, {None, 70})
        users = asyncio.run(endpoints["/admin/users"](None, ""))["users"]
        self.assertEqual({row["id"]: row["total_records"] for row in users}, {1: 2, 2: 0})


if __name__ == "__main__":
    unittest.main()
