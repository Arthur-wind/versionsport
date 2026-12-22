"""签发和合并 AI 跟练的服务端累计成绩。凭证不包含图像或关节坐标。"""

from collections import defaultdict
import hmac
from math import isfinite
from numbers import Real
import re
from time import time
from typing import NamedTuple

from motion_scoring import WEIGHTS, minimum_half_centiseconds


MAX_RECEIPTS = 512  # 20 个动作 × 8 组，另留暂停、恢复的片段
RECEIPT_TTL = 12 * 60 * 60
_INVALID = "跟练成绩凭证无效，请核对本次训练"
_WRONG_PLAN = "跟练成绩与当前账号或计划不符"


def _signature(key, body):
    # 与其他用途的签名隔离，版本随凭证格式变化。
    return hmac.digest(key, b"versionsport:follow:v1\0" + body.encode("ascii"), "sha256").hex()


def _number(value, maximum):
    return (isinstance(value, Real) and not isinstance(value, bool)
            and 0 <= value <= maximum and isfinite(value))


def credited_centiseconds(exercise, summary):
    duration = int(round(summary["duration_seconds"] * 100))
    if exercise == "plank":
        # 1.999 秒虽显示为 2.00，若只确认 1 整秒，不能凭舍入多给一秒。
        return min(duration, summary["final_count"] * 100 + 99)
    return duration


def issue_receipt(key: bytes, uid: int, plan_id: int, group_index: int, exercise_type: str,
                  stream_id: str, summary: dict | None) -> str | None:
    """仅签发分析器完整周期或有效支撑的累计摘要。每个工作片段使用服务端独立随机 ID。"""
    if (not key or not isinstance(summary, dict) or exercise_type not in WEIGHTS
            or not isinstance(stream_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", stream_id)
            or type(uid) is not int or uid <= 0 or type(plan_id) is not int or plan_id <= 0
            or type(group_index) is not int or not 0 <= group_index < 160):
        return None
    hold = exercise_type == "plank"
    count = summary.get("final_count")
    score = summary.get("avg_score")
    seconds = summary.get("duration_seconds")
    if (summary.get("score_basis") != ("hold" if hold else "repetitions")
            or type(count) is not int or count <= 0
            or not _number(score, 100) or not _number(seconds, 43_200.25)):
        return None

    # 分析器时间和分数保留两位小数，签发时转为整数，跨片段相加不积累浮点误差。
    duration = credited_centiseconds(exercise_type, summary)
    points = int(round(score * 100))
    if hold:
        if not count * 100 <= int(round(seconds * 100)) <= (count + 1) * 100:
            return None
    elif duration < count * 2 * minimum_half_centiseconds(exercise_type):
        # 与 Repetitions._finish 的两个半周期采样下限一致。
        return None
    body = f"{uid}.{plan_id}.{group_index}.{exercise_type}.{stream_id}.{count}.{duration}.{points}.{int(time())}"
    return body + "." + _signature(key, body)


class _Sample(NamedTuple):
    group: int
    count: int
    duration: int
    points: int


def _read(key, token, uid, plan_id, groups, now):
    if not isinstance(token, str) or len(token) > 256 or not token.isascii():
        raise ValueError(_INVALID)
    body, _, signature = token.rpartition(".")
    if not hmac.compare_digest(signature, _signature(key, body)):
        raise ValueError(_INVALID)
    user, plan, index, exercise, stream, count, duration, points, issued = body.split(".")
    group = int(index)
    if (int(user) != uid or int(plan) != plan_id or not 0 <= group < len(groups)
            or groups[group] != exercise):
        raise ValueError(_WRONG_PLAN)
    if not -30 <= now - int(issued) < RECEIPT_TTL:
        raise ValueError("跟练成绩凭证已过期，请重新训练或仅保存计时")
    return stream, _Sample(group, int(count), int(duration), int(points))


def verify_follow(key: bytes, uid: int, plan_id: int, items: list[dict], receipts: list[str]) -> dict:
    """items 必须来自服务器读出的本人计划。无有效成绩时保留空分数，计时另行处理。"""
    if not key or not isinstance(receipts, list) or len(receipts) > MAX_RECEIPTS:
        raise ValueError(_INVALID)
    groups = [item["exercise_type"] for item in items for _ in item["sets"]]
    latest = {}
    now = int(time())
    for token in receipts:
        stream, sample = _read(key, token, uid, plan_id, groups, now)
        previous = latest.get(stream)
        if previous and previous.group != sample.group:
            raise ValueError(_WRONG_PLAN)
        # 同一条流反复返回累计结果。即使乱序重发，也只取进度最大的一份。
        if not previous or sample.duration > previous.duration:
            latest[stream] = sample

    by_group = defaultdict(list)
    for sample in latest.values():
        by_group[sample.group].append(sample)

    results = []
    index = 0
    for item in items:
        hold = item["exercise_type"] == "plank"
        scored = weighted = units = 0
        for group in item["sets"]:
            samples = by_group[index]
            index += 1
            if not samples:
                continue
            limit = group["duration_seconds"] * 100
            duration = sum(s.duration for s in samples)
            # 每组只留一次 200 ms 走表延迟与舍入余量，不能对每次暂停重复放宽。
            if duration > limit + 25:
                raise ValueError("本组识别时长超过计划时长，请核对跟练进度")
            scored += 1
            if hold:
                # 以支撑的有效时间分配权重，边界延迟不计入有效秒数。
                weighted += sum(s.points * s.duration for s in samples) * min(duration, limit) / duration
                units += min(duration, limit)
            else:
                weighted += sum(s.points * s.count for s in samples)
                units += sum(s.count for s in samples)
        results.append({
            "score": round(weighted / units / 100, 2) if units else None,
            "count": units // 100 if hold else units,
            "scored_groups": scored,
        })
    scores = [row["score"] for row in results if row["score"] is not None]
    return {
        "items": results,
        "score": round(sum(scores) / len(scores), 1) if scores else None,
        "scored_groups": sum(row["scored_groups"] for row in results),
    }
