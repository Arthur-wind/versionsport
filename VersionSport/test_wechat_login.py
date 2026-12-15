"""微信登录回归测试。只使用临时配置、模拟微信响应和模拟数据库。"""

import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import api_server as api


class WechatLoginTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        base = root / "VersionSport"
        base.mkdir()
        self.env = base / ".env"
        self.project = root / "VersionSportMiniProgram" / "project.config.json"
        self.project.parent.mkdir()
        self.project.write_text('{"appid":"wx1234567890abcdef"}', encoding="utf-8")
        self.enterContext(patch.object(api, "BASE_DIR", base))
        self.enterContext(patch.object(api, "APP_HOST", "127.0.0.1"))
        self.enterContext(patch.object(api, "_WECHAT_ENV", {}))
        self.exchange = self.enterContext(patch.object(api, "_wechat_json_request"))
        self.enterContext(patch.object(api, "check_db_connection", return_value=True))
        self.db = self.enterContext(patch.object(api, "get_db_connection"))
        self.session = self.enterContext(patch.object(api, "_create_app_session", return_value={"token": "test"}))

    def test_missing_settings_never_contact_wechat(self):
        for handler in (api.login_wechat_user, api.login_or_register_wechat):
            result = handler({"code": "test-code"})
            self.assertEqual(result["code"], "WECHAT_NOT_CONFIGURED")
            response = asyncio.run(api._app_auth_response(result))
            self.assertEqual(response.status_code, 503)
        self.exchange.assert_not_called()
        self.db.assert_not_called()
        self.session.assert_not_called()

    def test_local_settings_reload_and_process_override(self):
        self.assertFalse(api._wechat_credentials_ready())
        self.env.write_text("WECHAT_APP_SECRET=test-only", encoding="utf-8")
        self.assertTrue(api._wechat_credentials_ready())
        self.project.write_text('{"appid":"touristappid"}', encoding="utf-8")
        self.assertFalse(api._wechat_credentials_ready())
        self.env.write_text("WECHAT_APP_ID=wxabcdef1234567890\nWECHAT_APP_SECRET=test-only", encoding="utf-8")
        self.assertEqual(api._wechat_credentials(), ("wxabcdef1234567890", "test-only"))
        api._WECHAT_ENV["WECHAT_APP_SECRET"] = "override"
        self.assertEqual(api._wechat_credentials()[1], "override")

    def test_invalid_code_never_issues_session(self):
        self.env.write_text("WECHAT_APP_SECRET=test-only", encoding="utf-8")
        self.exchange.return_value = {"errcode": 40029}
        result = api.login_wechat_user({"code": "invalid"})
        self.assertFalse(result["success"])
        self.db.assert_not_called()
        self.session.assert_not_called()

    def test_verified_wechat_user_needs_registration_or_existing_binding(self):
        self.env.write_text("WECHAT_APP_SECRET=test-only", encoding="utf-8")
        self.exchange.return_value = {"openid": "test-openid", "session_key": "test-key"}
        cursor = self.db.return_value.cursor.return_value
        cursor.fetchone.return_value = None
        result = api.login_wechat_user({"code": "first"})
        url = urlsplit(self.exchange.call_args.args[0])
        self.assertEqual((url.scheme, url.netloc, url.path), ("https", "api.weixin.qq.com", "/sns/jscode2session"))
        self.assertEqual(parse_qs(url.query), {
            "appid": ["wx1234567890abcdef"], "secret": ["test-only"],
            "js_code": ["first"], "grant_type": ["authorization_code"],
        })
        response = asyncio.run(api._app_auth_response(result))
        self.assertTrue(json.loads(response.body)["registration_required"])
        self.session.assert_not_called()
        cursor.fetchone.return_value = {"id": 42}
        with patch.object(api, "get_user_profile", return_value={"id": 42}):
            result = api.login_wechat_user({"code": "second"})
            response = asyncio.run(api._app_auth_response(result))
        self.session.assert_called_once_with(42)
        self.assertEqual(json.loads(response.body), {"success": True, "message": "登录成功", "user": {"id": 42}, "token": "test"})
