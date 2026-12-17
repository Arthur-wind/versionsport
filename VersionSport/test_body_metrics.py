"""Offline coverage of input validation and the account-scoped measurement queries."""
from contextlib import contextmanager
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
import sqlite3
import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from mysql.connector import IntegrityError, errorcode
from pydantic import ValidationError

from body_metrics import Measurement, TABLE_SQL, _day, ensure_body_metrics, register_body_routes


class MemoryCursor:
    """Run the same read/write SQL on synthetic rows, with SQLite parameter syntax."""

    def __init__(self, connection):
        self.cursor = connection.cursor()

    def execute(self, sql, params=()):
        values = [str(value) if isinstance(value, (date, Decimal)) else value for value in params]
        try:
            self.cursor.execute(sql.split(" ENGINE=")[0].replace("%s", "?"), values)
        except sqlite3.IntegrityError as exc:
            if "UNIQUE" in str(exc):
                raise IntegrityError(errno=errorcode.ER_DUP_ENTRY) from exc
            raise
        self.rowcount = self.cursor.rowcount

    def fetchall(self):
        return [dict(row) for row in self.cursor.fetchall()]


class MeasurementsTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            PRAGMA foreign_keys = ON;
            CREATE TABLE users (id INT PRIMARY KEY, weight_kg INT);
            INSERT INTO users VALUES (1,70), (2,85);
        """)
        ensure_body_metrics(MemoryCursor(self.db))
        ensure_body_metrics(MemoryCursor(self.db))

        @contextmanager
        def memory(connect):
            with connect() as connection:
                yield MemoryCursor(connection)

        self.enterContext(patch("body_metrics.transaction", memory))
        app = FastAPI()
        register_body_routes(app, lambda: 1, lambda: self.db)
        routes = {route.name: route.endpoint for route in app.routes}
        self.read = routes["measurements"]
        self.save = routes["save_measurement"]
        self.delete = routes["delete_measurement"]

    def test_schema_and_input_validation(self):
        self.assertIn(TABLE_SQL.strip() + ";", Path(__file__).with_name("schema.sql").read_text(encoding="utf-8"))
        self.assertEqual(Measurement(hip_cm="81.4").hip_cm, Decimal("81.4"))
        self.assertIsNone(Measurement(weight_kg=20, waist_cm=300).hip_cm)
        for values in ({}, {"weight_kg": 19.9}, {"waist_cm": 300.1}, {"hip_cm": 60.55},
                       {"weight_kg": 50, "revision": True}, {"weight_kg": 65, "user_id": 1}):
            with self.subTest(values=values), self.assertRaises(ValidationError):
                Measurement(**values)
        for bad in ("1899-12-31", "2024-02-30", (_day(None) + timedelta(days=1)).isoformat()):
            with self.subTest(day=bad), self.assertRaises(HTTPException) as error:
                self.read(bad, 7, 1)
            self.assertEqual(error.exception.status_code, 422)

    def test_range_order_optional_values_and_account_isolation(self):
        for day in ("2024-03-01", "2024-02-29", "2024-02-28"):
            self.save(day, Measurement(waist_cm=76.2), 1)
        self.save("2024-02-29", Measurement(weight_kg=66), 2)
        result = self.read("2024-03-01", 2, 1)
        self.assertEqual(result["start"], date(2024, 2, 29))
        self.assertEqual([r["measured_on"] for r in result["records"]], ["2024-02-29", "2024-03-01"])
        self.assertIsNone(result["records"][0]["weight_kg"])
        self.assertEqual(self.read("2024-03-01", 2, 2)["records"][0]["weight_kg"], 66)
        self.assertEqual(self.read("1900-01-01", 90, 1)["start"], date(1900, 1, 1))

    def test_stale_edit_and_deletion_do_not_overwrite_newer_values(self):
        day = "2024-05-01"
        new = Measurement(weight_kg=65, hip_cm=90)
        first = self.save(day, new, 1)["record"]
        update = Measurement(weight_kg=64.1, revision=first["revision"])
        current = self.save(day, update, 1)["record"]
        for action, args in ((self.save, (day, new, 1)), (self.save, (day, update, 1)),
                             (self.save, (day, update, 2)), (self.delete, (day, current["revision"], 2)),
                             (self.delete, (day, first["revision"], 1))):
            with self.subTest(args=args), self.assertRaises(HTTPException) as error:
                action(*args)
            self.assertEqual(error.exception.status_code, 409)
        record, = self.read(day, 1, 1)["records"]
        self.assertEqual(record["weight_kg"], 64.1)
        self.assertIsNone(record["hip_cm"])
        self.assertEqual(self.db.execute("SELECT weight_kg FROM users WHERE id=1").fetchone()[0], 70)
        self.delete(day, current["revision"], 1)
        self.assertEqual(self.read(day, 1, 1)["records"], [])

    def test_account_deletion_cascades_only_for_owner(self):
        day = "2024-05-01"
        for uid in (1, 2):
            self.save(day, Measurement(weight_kg=82), uid)
        self.db.execute("DELETE FROM users WHERE id=1")
        self.assertEqual(self.read(day, 1, 1)["records"], [])
        self.assertEqual(len(self.read(day, 1, 2)["records"]), 1)


if __name__ == "__main__":
    unittest.main()
