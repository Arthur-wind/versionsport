"""实时工作段的保存凭证。与计划跟练的签名、载荷和校验分离。"""
from collections import OrderedDict
import hmac
import time

from motion_session import record_seconds, trusted


TTL_SECONDS = 3600
# 仅用于旧协议没有最终回包的情况。失效、跨进程或重启后无法核实则拒绝保存。
_legacy = OrderedDict()


def _body(uid, sid, exercise, count, seconds, score, issued):
    return f"{uid}.{sid}.{exercise}.{count}.{seconds}.{score:.2f}.{issued}".encode("ascii")


def _signature(key, body):
    return hmac.digest(key, b"versionsport:realtime:final:v1\0" + body, "sha256").hex()


def issue_live(key, uid, sid, exercise, result):
    if not key or not trusted(result):
        return None
    summary = result["summary"]
    issued = int(time.time())
    body = _body(uid, sid, exercise, summary["final_count"], record_seconds(exercise, summary),
                 summary["avg_score"], issued)
    return f"{issued}.{_signature(key, body)}"


def forget_previous(uid, sid):
    _legacy.pop((uid, sid), None)


def confirm_legacy(uid, sid, token):
    if token:
        _legacy[uid, sid] = token
        if len(_legacy) > 2048:
            _legacy.popitem(last=False)


def verify_live(key, uid, sid, exercise, count, seconds, score, proof):
    if not key or not sid or not seconds or not count or round(score, 2) != score:
        return False
    token = _legacy.get((uid, sid)) if proof is None else proof
    if not isinstance(token, str) or not token.isascii() or len(token) > 90:
        return False
    issued, _, signature = token.partition(".")
    if not issued.isdecimal() or not 0 <= int(time.time()) - int(issued) < TTL_SECONDS:
        return False
    return hmac.compare_digest(signature, _signature(key, _body(uid, sid, exercise, count, seconds, score, issued)))
