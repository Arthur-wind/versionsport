"""Scenarios run against an in-memory store and a fake SMS transport only."""
import json
import os
import sqlite3
import unittest
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from sms_recovery import SmsRecovery, TencentSms, register_sms_routes


PHONE = "13800000000"
OTHER = "13900000000"
BIND = "/user/recovery-phone"
RESET = "/auth/password-reset"


class Cursor(sqlite3.Cursor):
    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()

    def execute(self, sql, args=()):
        if sql.startswith("SET SESSION"):
            return self
        sql = sql.replace("%s", "?").replace(" FOR UPDATE", "")
        sql = sql.replace("ON DUPLICATE KEY UPDATE bucket=bucket", "ON CONFLICT DO NOTHING")
        sql = sql.replace("IF(?,UTC_TIMESTAMP(6),NULL)", "iif(?,CURRENT_TIMESTAMP,NULL)")
        return super().execute(sql.replace(" LIMIT 100", ""), args)


class Database(sqlite3.Connection):
    def cursor(self, **kwargs):
        return super().cursor(factory=Cursor)

    def close(self):
        pass


class RecoveryTest(unittest.TestCase):
    def setUp(self):
        db = self.db = sqlite3.connect(":memory:", factory=Database, check_same_thread=False)
        self.addCleanup(sqlite3.Connection.close, db)
        db.row_factory = sqlite3.Row
        db.executescript("""
            CREATE TABLE users(id PRIMARY KEY,password,phone UNIQUE,phone_verified_at,wechat_openid,role);
            INSERT INTO users VALUES(1,'old','13800000000','verified','wx1','normal'),
                                    (2,'old','13900000000',NULL,'wx2','vip'),
                                    (3,'old','13700000000','verified',NULL,'admin');
            CREATE TABLE app_sessions(user_id);
            INSERT INTO app_sessions VALUES(1),(1),(2);
            CREATE TABLE sms_challenges(tag PRIMARY KEY,user_id,proof,tries,expires_s);
            CREATE TABLE sms_limits(bucket PRIMARY KEY,hits,until_s);
        """)
        with patch.dict(os.environ, {"SMS_SECRET_KEY": ""}):
            service = self.service = SmsRecovery(lambda: db, lambda p: "hash-" + p,
                lambda p, saved: {"success": p == saved}, lambda c: {"success": True, "openid": c})
        service.provider = Mock(ready=True)
        service.provider.send.return_value = True
        service.key = b"x" * 32
        self.uid = 2
        app = FastAPI()
        register_sms_routes(app, lambda: self.uid, service)
        self.api = TestClient(app)
        self.addCleanup(self.api.close)
        self.clock = self.enterContext(patch("sms_recovery.time", wraps=__import__("time")))
        self.clock.time.return_value = 10000

    def post(self, url, phone=PHONE, **body):
        return self.api.post(url, json=dict(phone=phone, **body))

    def send(self, url=RESET, phone=PHONE):
        result = self.post(url + "/send", phone)
        self.assertEqual(result.status_code, 200, result.text)
        target, code, purpose = self.service.provider.send.call_args.args
        self.assertEqual((target, purpose), (phone, "bind" if url == BIND else "reset"))
        self.assertRegex(code, "^[0-9]{6}$")
        self.assertNotIn(phone, result.text)
        self.assertNotIn(code, result.text)
        return code

    def confirm(self, code, phone=PHONE):
        return self.post(RESET + "/confirm", phone, code=code, new_password="new-pass")

    def test_reset_once_and_revoke_only_this_account(self):
        code = self.send()
        self.assertEqual(self.confirm(code, OTHER).status_code, 400)
        self.assertEqual(self.confirm(code).status_code, 200)
        self.assertEqual(self.confirm(code).status_code, 400)
        self.assertEqual(self.db.execute("SELECT password FROM users WHERE id=1").fetchone()[0], "hash-new-pass")
        self.assertEqual([r[0] for r in self.db.execute("SELECT user_id FROM app_sessions")], [2])

    def test_unknown_unverified_and_admin_receive_no_sms_and_identical_reply(self):
        results = [self.post(RESET + "/send", n).json() for n in (OTHER, "13700000000", "13600000000", PHONE)]
        self.assertTrue(all(r == results[0] for r in results))
        self.service.provider.send.assert_called_once()

    def test_expiry_and_resend(self):
        with patch("sms_recovery.secrets.randbelow", side_effect=[12, 13]):
            previous = self.send()
            self.clock.time.return_value += 61
            code = self.send()
        self.assertEqual(self.confirm(previous).status_code, 400)
        self.clock.time.return_value += 300
        self.assertEqual(self.confirm(code).status_code, 400)

    def test_five_wrong_attempts_exhaust_code(self):
        code = self.send()
        for i in range(5):
            self.assertEqual(self.confirm("000000" if code != "000000" else "123456").status_code, 400)
        self.assertEqual(self.confirm(code).status_code, 400)

    def test_cooldown_and_hourly_limit(self):
        for i in range(5):
            self.send()
            retry = self.post(RESET + "/send")
            self.assertEqual(retry.status_code, 429)
            self.assertGreater(retry.json()["detail"]["retry_after"], 0)
            self.clock.time.return_value += 61
        self.assertEqual(self.post(RESET + "/send").status_code, 429)
        self.assertEqual(self.service.provider.send.call_count, 5)

    def test_bind_requires_both_factors_then_enables_recovery(self):
        code = self.send(BIND, OTHER)
        self.assertEqual(self.confirm(code, OTHER).status_code, 400)
        bind = lambda pwd: self.post(BIND + "/confirm", OTHER, code=code, password=pwd)
        self.assertEqual(bind("incorrect").status_code, 403)
        self.assertTrue(bind("old").json()["phone_verified"])
        self.clock.time.return_value += 61
        self.assertEqual(self.confirm(self.send(RESET, OTHER), OTHER).status_code, 200)

    def test_wechat_change_and_remove_invalidates_previous_code(self):
        self.uid = 1
        old = self.send()
        number = "13500000000"
        code = self.send(BIND, number)
        bind = lambda wx: self.post(BIND + "/confirm", number, code=code, wechat_code=wx)
        self.assertEqual(bind("wx2").status_code, 403)
        self.assertTrue(bind("wx1").json()["phone_verified"])
        self.assertEqual(self.confirm(old).status_code, 400)
        self.assertFalse(self.post(BIND + "/confirm", "", wechat_code="wx1").json()["phone_verified"])
        self.assertIsNone(self.db.execute("SELECT phone FROM users WHERE id=1").fetchone()[0])

    def test_invalid_input_and_not_configured(self):
        self.assertEqual(self.post(RESET + "/send", "12345678901").status_code, 400)
        self.assertEqual(self.post(BIND + "/send", PHONE).status_code, 409)
        self.service.provider.ready = False
        self.assertEqual(self.post(RESET + "/send").status_code, 503)
        self.service.provider.send.assert_not_called()

    def test_delivery_failure_invalidates_current_code(self):
        self.service.provider.send.side_effect = RuntimeError("sensitive")
        with self.assertLogs("sms_recovery", level="WARNING") as logs:
            code = self.send()
        self.assertNotIn("sensitive", str(logs.output))
        self.assertEqual(self.confirm(code).status_code, 400)

    def test_existing_code_invalid_after_password_change(self):
        code = self.send()
        self.db.execute("UPDATE users SET password='other' WHERE id=1")
        self.assertEqual(self.confirm(code).status_code, 400)

    def test_gateway_serialization_without_network(self):
        with patch.dict(os.environ, {"SMS_SECRET_ID": "demo", "SMS_SECRET_KEY": "fake",
                                   "SMS_SIGN_NAME": "测试", "SMS_SDK_APP_ID": "1400000000",
                                   "SMS_BIND_TEMPLATE_ID": "12", "SMS_RESET_TEMPLATE_ID": "13"}):
            gateway = TencentSms()
        self.assertTrue(gateway.ready)
        with patch.object(gateway.client, "call") as call:
            for purpose, template, status in [("bind", "12", "Ok"), ("reset", "13", "FailedOperation")]:
                call.return_value = json.dumps({"Response": {"SendStatusSet": [{"Code": status}]}})
                self.assertEqual(gateway.send(PHONE, "001234", purpose), status == "Ok")
                action, args = call.call_args.args
                self.assertEqual(action, "SendSms")
                self.assertEqual(args["PhoneNumberSet"], ["+86" + PHONE])
                self.assertEqual(args["TemplateId"], template)
                self.assertEqual(args["TemplateParamSet"], ["001234", "5"])


if __name__ == "__main__":
    unittest.main()
