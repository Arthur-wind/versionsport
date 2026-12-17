"""手机号验证与密码找回。使用 InnoDB 行锁在多个进程间共享限流和一次性凭证。"""
import hmac
import logging
import os
import re
import secrets
import time

from fastapi import BackgroundTasks, Depends, HTTPException, Request
from mysql.connector import IntegrityError

from privacy import transaction


TTL = 300
ATTEMPTS = 5
COOLDOWN = 60
LOG = logging.getLogger(__name__)


def reject(status, code, message, **details):
    raise HTTPException(status, {"code": code, "message": message, **details})


def unavailable():
    reject(503, "SMS_UNAVAILABLE", "短信服务暂不可用，请稍后重试")


def invalid_code():
    reject(400, "SMS_INVALID_CODE", "验证码无效或已过期")


def ensure_sms_tables(connect):
    try:
        with transaction(connect) as cursor:
            cursor.execute("""CREATE TABLE IF NOT EXISTS sms_limits (
                bucket BINARY(32) PRIMARY KEY, hits INT NOT NULL, until_s BIGINT NOT NULL,
                KEY idx_sms_until(until_s)
            ) ENGINE=InnoDB""")
            cursor.execute("""CREATE TABLE IF NOT EXISTS sms_challenges (
                tag BINARY(32) PRIMARY KEY, user_id INT NOT NULL, proof BINARY(32) NOT NULL,
                tries INT NOT NULL, expires_s BIGINT NOT NULL, KEY idx_sms_expiry(expires_s),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB""")
        return True
    except HTTPException:
        LOG.error("短信验证表初始化失败")
        return False


class TencentSms:
    def __init__(self):
        self.settings = {k: os.getenv("SMS_" + k, "").strip() for k in
                         ("SECRET_ID", "SECRET_KEY", "SDK_APP_ID", "SIGN_NAME",
                          "BIND_TEMPLATE_ID", "RESET_TEMPLATE_ID")}
        self.ready = False
        if not all(self.settings.values()):
            return
        try:
            from tencentcloud.common.credential import Credential
            from tencentcloud.common.profile.client_profile import ClientProfile
            from tencentcloud.sms.v20210111 import sms_client, models
        except ImportError:
            LOG.error("缺少腾讯云短信 SDK")
            return
        profile = ClientProfile()
        profile.httpProfile.reqTimeout = 6
        self.client = sms_client.SmsClient(
            Credential(self.settings["SECRET_ID"], self.settings["SECRET_KEY"]),
            os.getenv("SMS_REGION") or "ap-guangzhou", profile)
        self.make_request = models.SendSmsRequest
        self.ready = True

    def send(self, phone, code, purpose):
        req = self.make_request()
        req.PhoneNumberSet = ["+86" + phone]
        req.SmsSdkAppId = self.settings["SDK_APP_ID"]
        req.SignName = self.settings["SIGN_NAME"]
        req.TemplateId = self.settings[purpose.upper() + "_TEMPLATE_ID"]
        req.TemplateParamSet = [code, str(TTL // 60)]
        result = self.client.SendSms(req)
        statuses = result.SendStatusSet or []
        return len(statuses) == 1 and statuses[0].Code == "Ok"


def field(payload, key):
    value = payload.get(key)
    return value if isinstance(value, str) else ""


def check_phone(payload):
    phone = field(payload, "phone")
    if not re.fullmatch("1[3-9][0-9]{9}", phone):
        reject(400, "INVALID_PHONE", "请输入正确的 11 位手机号")
    return phone


def limited(cursor, bucket, limit, window, now):
    # 插入新桶或锁定已有桶。过期后从下一次请求重新起算。
    cursor.execute("""INSERT INTO sms_limits(bucket,hits,until_s) VALUES (%s,0,%s)
                      ON DUPLICATE KEY UPDATE bucket=bucket""", (bucket, now + window))
    cursor.execute("SELECT hits,until_s FROM sms_limits WHERE bucket=%s FOR UPDATE", (bucket,))
    row = cursor.fetchone()
    hits, until = row["hits"], row["until_s"]
    if now >= until:
        hits, until = 0, now + window
    if hits >= limit:
        reject(429, "SMS_RATE_LIMIT", "操作过于频繁，请稍后再试", retry_after=until - now)
    cursor.execute("UPDATE sms_limits SET hits=%s,until_s=%s WHERE bucket=%s", (hits + 1, until, bucket))


class SmsRecovery:
    def __init__(self, connect, hash_password, verify_password, exchange):
        self.connect, self.hash_password = connect, hash_password
        self.verify, self.exchange = verify_password, exchange
        self.key = os.getenv("SMS_CODE_SECRET", "").strip().encode()
        self.provider = TencentSms()

    @property
    def configured(self):
        return len(self.key) >= 32 and self.provider.ready

    def digest(self, *parts):
        return hmac.digest(self.key, b"\0".join(str(p).encode() for p in parts), "sha256")

    def proof(self, user, tag, expires, code):
        # 密码、验证时间或绑定号码发生变化时，旧凭证也随之失效。
        return self.digest("proof", user["id"], user["password"], user["phone"],
                           user["phone_verified_at"], tag.hex(), expires, code)

    @staticmethod
    def account(cursor, phone, uid):
        where = "id=%s" if uid else "phone=%s AND phone_verified_at IS NOT NULL"
        cursor.execute(f"""SELECT id, password, phone, phone_verified_at, wechat_openid, role
                           FROM users WHERE {where} LIMIT 1 FOR UPDATE""", (uid or phone,))
        row = cursor.fetchone()
        if not row or row["role"] == "admin":
            if uid:
                reject(403, "IDENTITY_FAILED", "此账号不可使用短信找回")
            return None
        return row

    def send(self, phone, ip, background, uid=None):
        if not self.configured:
            unavailable()
        purpose = "bind" if uid else "reset"
        now = int(time.time())
        expires = now + TTL
        tag = self.digest(purpose, phone, uid)
        code = f"{secrets.randbelow(1_000_000):06d}"
        with transaction(self.connect) as cursor:
            cursor.execute("DELETE FROM sms_limits WHERE until_s <= %s LIMIT 100", (now,))
            cursor.execute("DELETE FROM sms_challenges WHERE expires_s <= %s LIMIT 100", (now,))
            limited(cursor, self.digest("ip", ip), 30, 3600, now)
            if uid:
                limited(cursor, self.digest("user", uid), 10, 3600, now)
            limited(cursor, self.digest("phone", phone), 5, 3600, now)
            limited(cursor, self.digest("cooldown", phone), 1, COOLDOWN, now)
            user = self.account(cursor, phone, uid)
            if uid:
                cursor.execute("SELECT id FROM users WHERE phone=%s AND id<>%s LIMIT 1", (phone, uid))
                if cursor.fetchone():
                    reject(409, "PHONE_IN_USE", "该号码已被其他账号使用")
            if user:
                proof = self.proof(user, tag, expires, code)
                cursor.execute("DELETE FROM sms_challenges WHERE tag=%s", (tag,))
                cursor.execute("""INSERT INTO sms_challenges(tag,user_id,proof,tries,expires_s)
                                  VALUES (%s,%s,%s,%s,%s)""", (tag, user["id"], proof, ATTEMPTS, expires))
        # 匿名接口在返回后再投递，不通过供应商响应时间或错误暴露账号是否存在。
        if user:
            if uid:
                if not self.deliver(phone, code, purpose, tag, proof):
                    unavailable()
            else:
                background.add_task(self.deliver, phone, code, purpose, tag, proof)
        return {"success": True, "retry_after": COOLDOWN, "expires_in": TTL,
                "message": "验证码已发送，5 分钟内有效" if uid else "若该手机号已验证，将收到短信验证码，5 分钟内有效。"}

    def deliver(self, phone, code, purpose, tag, proof):
        try:
            if self.provider.send(phone, code, purpose):
                return True
        except Exception:
            # SDK 异常可能包含请求内容，日志和响应均不输出。
            pass
        LOG.warning("短信投递失败，已请求撤销本次验证码")
        with transaction(self.connect) as cursor:
            cursor.execute("DELETE FROM sms_challenges WHERE tag=%s AND proof=%s", (tag, proof))
        return False

    def consume(self, cursor, user, phone, code, uid):
        tag = self.digest("bind" if uid else "reset", phone, uid)
        cursor.execute("SELECT * FROM sms_challenges WHERE tag=%s FOR UPDATE", (tag,))
        row = cursor.fetchone()
        if not row or not user or row["user_id"] != user["id"]:
            return False
        valid = row["expires_s"] > time.time() and hmac.compare_digest(
            row["proof"], self.proof(user, tag, row["expires_s"], code))
        if valid or row["tries"] <= 1 or row["expires_s"] <= time.time():
            cursor.execute("DELETE FROM sms_challenges WHERE tag=%s", (tag,))
        else:
            cursor.execute("UPDATE sms_challenges SET tries=tries-1 WHERE tag=%s", (tag,))
        return valid

    def confirm(self, payload, ip, uid=None):
        unlink = uid and payload.get("phone") == ""
        phone = "" if unlink else check_phone(payload)
        code = field(payload, "code")
        if not unlink:
            if not self.configured:
                unavailable()
            if not re.fullmatch("[0-9]{6}", code):
                invalid_code()
        new_password = field(payload, "new_password")
        if not uid and (not 6 <= len(new_password) <= 32 or not new_password.strip()):
            reject(400, "INVALID_PASSWORD", "新密码需为 6 至 32 位且不能全为空格")

        # 限流独立提交，身份验证失败或后续回滚也会消耗额度。
        with transaction(self.connect) as cursor:
            limited(cursor, self.digest("check", ip), 60, 600, int(time.time()))
            if uid:
                limited(cursor, self.digest("identity", uid), 10, 600, int(time.time()))
        wechat = field(payload, "wechat_code")
        identity = self.exchange(wechat) if uid and 0 < len(wechat) <= 256 else {}
        with transaction(self.connect) as cursor:
            user = self.account(cursor, phone, uid)
            if uid:
                password = field(payload, "password")
                by_wechat = (identity.get("success") and identity.get("openid")
                             and identity["openid"] == user["wechat_openid"])
                if not by_wechat and not (0 < len(password) <= 128 and self.verify(password, user["password"])["success"]):
                    reject(403, "IDENTITY_FAILED", "当前账号身份验证失败，请重试")
            valid = unlink or self.consume(cursor, user, phone, code, uid)
            if valid:
                if uid:
                    try:
                        cursor.execute("""UPDATE users SET phone=%s,
                                          phone_verified_at=IF(%s,UTC_TIMESTAMP(6),NULL) WHERE id=%s""",
                                       (phone or None, bool(phone), uid))
                    except IntegrityError:
                        reject(409, "PHONE_IN_USE", "该号码已被其他账号使用")
                else:
                    cursor.execute("UPDATE users SET password=%s WHERE id=%s",
                                   (self.hash_password(new_password), user["id"]))
                    cursor.execute("DELETE FROM app_sessions WHERE user_id=%s", (user["id"],))
                cursor.execute("DELETE FROM sms_challenges WHERE user_id=%s", (user["id"],))
        # 先提交尝试次数，避免 HTTP 异常回滚计数。
        if not valid:
            invalid_code()
        if uid:
            return {"success": True, "phone": phone, "phone_verified": bool(phone)}
        return {"success": True, "message": "密码已重置，请重新登录"}


def register_sms_routes(app, auth, service):
    def client_ip(request):
        return request.client.host if request.client else "unknown"

    @app.post("/auth/password-reset/send")
    def send_reset(payload: dict, request: Request, tasks: BackgroundTasks):
        return service.send(check_phone(payload), client_ip(request), tasks)

    @app.post("/auth/password-reset/confirm")
    def reset(payload: dict, request: Request):
        return service.confirm(payload, client_ip(request))

    @app.post("/user/recovery-phone/send")
    def send_bind(payload: dict, request: Request, tasks: BackgroundTasks, uid: int = Depends(auth)):
        return service.send(check_phone(payload), client_ip(request), tasks, uid)

    @app.post("/user/recovery-phone/confirm")
    def bind(payload: dict, request: Request, uid: int = Depends(auth)):
        return service.confirm(payload, client_ip(request), uid)
