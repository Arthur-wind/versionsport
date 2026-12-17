"""Synthetic VIP plans and weekly reports, including a week spanning New Year."""
from datetime import date
from itertools import product
import sqlite3
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

import slim
from test_workout_records import MemoryConnection, api, dictionary_row


NORMALIZE = api._normalize_training_plan_items
PREFS = dict(goal="balanced", level="beginner", low_impact=True, minutes=8, days_per_week=3)
TODAY = date(2025, 1, 1)


class WeeklyTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(slim, "diary_date", return_value=TODAY))
        db = self.db = sqlite3.connect(":memory:", factory=MemoryConnection)
        db.row_factory = dictionary_row
        self.addCleanup(sqlite3.Connection.close, db)
        db.executescript("""
            CREATE TABLE users(id PRIMARY KEY, role);
            INSERT INTO users VALUES (1, 'vip'), (2, 'normal'), (3, 'coach'), (4, 'admin');
            CREATE TABLE training_plans(id INTEGER PRIMARY KEY, user_id, title, plan_date, status,
                                        source_type, total_duration_seconds, items_json);
            CREATE TABLE meal_entries(user_id, meal_date, calories);
            CREATE TABLE body_measurements(user_id, measured_on, weight_kg, waist_cm);
            CREATE TABLE exercise_records(id INTEGER PRIMARY KEY, user_id, exercise_type, score, count,
                duration, video_path, image_path, feedback, created_at, record_source, plan_id, weight_kg_snapshot);
        """)
        self.cursor = db.cursor()
        self.addCleanup(self.cursor.close)

    def report(self, uid=1, offset=0):
        return slim.weekly_report(self.cursor, uid, offset, api.EXERCISE_LABELS, api._normalize_duration_seconds)

    def test_vip_only_for_reports_and_saves(self):
        for uid in (2, 3, 4, 5):
            with self.assertRaises(HTTPException) as exc:
                self.report(uid)
            self.assertEqual(exc.exception.status_code, 403)
            with self.assertRaises(HTTPException) as exc:
                slim.save_week(self.cursor, uid, slim.SavePlan(**PREFS, preview_key="a" * 64), NORMALIZE)
            self.assertEqual(exc.exception.status_code, 403)
        for extra in ({"user_id": 1}, {"days_per_week": 7}, {"low_impact": "false"}, {"minutes": 0}):
            with self.assertRaises(ValidationError):
                slim.Preferences(**{**PREFS, **extra})

    def test_all_presets_fit_follow_timer_and_no_jump_preference(self):
        for goal, level, minutes, low_impact, day in product(
                ("balanced", "cardio", "strength"), ("beginner", "regular"), (5, 8, 12), (True, False), range(4)):
            p = slim.Preferences(goal=goal, level=level, minutes=minutes, low_impact=low_impact, days_per_week=4)
            w = slim.workout(p, day, NORMALIZE)
            moves = w["items"]
            if low_impact:
                self.assertNotIn("jumping_jack", [m["exercise_type"] for m in moves])
            sets = sum(len(m["sets"]) for m in moves)
            rest = (len(moves) - 1) * 30 + (sets - len(moves)) * 20
            self.assertEqual(w["total_duration_seconds"] + rest + 5, w["elapsed_seconds"])
            self.assertLessEqual(w["elapsed_seconds"], minutes * 60)

    def test_schedule_avoids_existing_days_and_rejects_stale_or_repeated_preview(self):
        prefs = slim.Preferences(**PREFS)
        def preview():
            return slim.build_week(self.cursor, 1, prefs, NORMALIZE, TODAY)
        def save(key):
            return slim.save_week(self.cursor, 1, slim.SavePlan(**PREFS, preview_key=key), NORMALIZE)
        first = preview()
        self.assertEqual(first["training_count"], 3)
        short_sessions = {frozenset(item["exercise_type"] for item in day["items"])
                          for day in first["days"] if day["kind"] == "training"}
        self.assertEqual(len(short_sessions), 3)
        self.db.execute("INSERT INTO training_plans(user_id,plan_date) VALUES (1,'2025-01-01')")
        with self.assertRaises(HTTPException) as exc:
            save(first["preview_key"])
        self.assertEqual(exc.exception.status_code, 409)
        next_week = preview()
        self.assertEqual(next_week["days"][0]["kind"], "occupied")
        self.assertEqual(len(save(next_week["preview_key"])["plan_ids"]), 2)
        with self.assertRaises(HTTPException):
            save(next_week["preview_key"])
        self.assertEqual(preview()["training_count"], 0)
        self.assertEqual(self.db.execute("SELECT COUNT(DISTINCT plan_date) AS n FROM training_plans").fetchone()["n"], 3)

    def test_week_boundaries_coverage_zero_and_measurement_deltas(self):
        self.assertIsNone(self.report()["intake_kcal"])
        self.db.executescript("""
            INSERT INTO body_measurements VALUES
              (1,'2024-12-30',68.3,NULL),(1,'2025-01-01',68.1,72),(2,'2025-01-01',90,84);
            INSERT INTO meal_entries VALUES (1,'2024-12-30',0),(1,'2024-12-29',400),(2,'2025-01-01',450);
            INSERT INTO training_plans(user_id,plan_date,status) VALUES
              (1,'2024-12-30','completed'),(1,'2025-01-02','pending'),(2,'2025-01-01','pending');
            INSERT INTO exercise_records(user_id,exercise_type,duration,created_at,record_source,plan_id,weight_kg_snapshot)
            VALUES (1,'plank',30,'2024-12-30 00:00:00','follow',1,68),
                   (1,'squat',60,'2024-12-30 00:00:00','follow',1,68),
                   (1,'squat',20,'2025-01-01 03:00:00','photo',NULL,68),
                   (1,'squat',30,'2025-01-01 23:59:59','realtime',NULL,NULL),
                   (2,'squat',80,'2025-01-01 03:00:00','realtime',NULL,90);
        """)
        r = self.report()
        self.assertEqual((r["start_date"], r["end_date"], len(r["days"])), ("2024-12-30", "2025-01-05", 3))
        self.assertEqual((r["plans_total"], r["plans_completed"]), (1, 1))
        self.assertEqual((r["sessions"], r["active_days"], r["duration_seconds"]), (2, 2, 120))
        self.assertIsNone(r["exercise_kcal"])
        self.assertEqual((r["intake_kcal"], r["meal_days"]), (0, 1))
        self.assertEqual(str(r["weight"]["delta"]), "-0.2")
        self.assertIsNone(r["waist"]["delta"])
        self.assertEqual(self.report(offset=-1)["intake_kcal"], 400)
