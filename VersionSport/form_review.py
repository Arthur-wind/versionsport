"""近 8 秒的二维动作模式。只输出参考分类，不产生分数或次数。"""
from collections import deque
from functools import lru_cache
import json
import math
from pathlib import Path

import numpy as np

MODEL = Path(__file__).with_name("models") / "form-v1.json"
JOINTS = {
    "squat": (11, 23, 25, 27),
    "pushup": (11, 13, 15, 23, 27),
    "shoulder_press": (11, 13, 15, 23),
    "bicep_curl": (11, 13, 15, 23),
}


def features(exercise, rows):
    """Camera translation, reflection and scale invariant. No ID, time or file metadata."""
    x = np.asarray(rows, dtype=float)
    indices = np.asarray(JOINTS[exercise])
    pairs = x[:, indices[:, None] + np.arange(2)]
    good = ((pairs[..., 2] >= .65) & (pairs[..., 2] <= 1) &
            np.isfinite(pairs).all(-1)).all(axis=1)
    torso = x[:, 23:25, :2] - x[:, 11:13, :2]
    lengths = np.linalg.norm(torso, axis=-1)
    good &= lengths > .015
    if exercise == "pushup":
        axis = x[:, 27:29, :2] - x[:, 11:13, :2]
        good &= np.abs(axis[..., 1]) < .8 * np.linalg.norm(axis, axis=-1)
    else:
        good &= torso[..., 1] > .3 * lengths
    if not good[-1].any() or good.any(1).mean() < .55:
        return None

    # Only use complete chains. Geometry is measured within one side of one frame.
    fr, side = np.nonzero(good)
    def p(i):
        return x[fr, i + side, :2]

    def norm(v):
        return np.linalg.norm(v, axis=1)

    def angle(a, b, c):
        u, v = p(a) - p(b), p(c) - p(b)
        return np.arccos(np.clip(np.sum(u*v, axis=1) / np.maximum(norm(u)*norm(v), 1e-7), -1, 1))

    scale = lengths[fr, side]
    trunk = (p(23) - p(11)) / scale[:, None]
    signals = [abs(trunk[:, 0]), trunk[:, 1]]
    if exercise == 'squat':
        main = angle(23, 25, 27)
        signals += [main, angle(11, 23, 25), angle(11, 23, 27)]
        segments = [(23, 25), (25, 27), (23, 27), (11, 27)]
    else:
        main = angle(11, 13, 15)
        signals += [main, angle(23, 11, 13), angle(23, 11, 15)]
        segments = [(11, 13), (13, 15), (11, 15), (23, 15)]
        if exercise == "pushup":
            signals += [angle(11, 23, 27)]
            segments += [(23, 27), (11, 27), (23, 13)]
    for a, b in segments:
        diff = (p(b) - p(a)) / scale[:, None]
        signals += [abs(diff[:, 0]), diff[:, 1], norm(diff)]

    # Reject static poses. A different resting angle on the other side is not motion.
    if not any((side == s).sum() >= 8 and
               np.ptp(np.percentile(main[side == s], [5, 95])) >= .36 for s in (0, 1)):
        return None
    values = np.column_stack(signals)
    low, mid, high = np.percentile(values, (10, 50, 90), axis=0)
    # How the rest of the body moves near each end of flexion.
    lo, hi = np.percentile(main, [25, 75])
    bottom = np.median(values[main <= lo], axis=0)
    top = np.median(values[main >= hi], axis=0)
    return np.concatenate([low, mid, high, high-low, bottom, top, top-bottom])


@lru_cache(maxsize=1)
def models():
    try:
        payload = json.loads(MODEL.read_text(encoding="utf-8"))
        if payload.get("version") == "form-v1":
            return payload["models"]
    except (OSError, ValueError, KeyError, AttributeError):
        pass
    return {}


def predict(model, vector):
    if model["kind"] == "linear":
        return float(np.dot(vector, model["weights"]) + model["intercept"]) >= 0
    votes = 0.
    for tree in model["trees"]:
        i = 0
        while len(tree[i]) > 1:
            j, threshold, left, right = tree[i]
            i = left if vector[j] <= threshold else right
        votes += tree[i][0]
    return votes > len(model["trees"]) * .5


class FormWindow:
    def __init__(self, exercise):
        self.exercise = exercise
        self.frames = deque(maxlen=60)
        self.last_time = self.inferred = None
        self.value = None
        self.anchor = None

    def sample(self, points, image, now):
        if not math.isfinite(now):
            self.__init__(self.exercise)
            return False
        if self.last_time is not None and not 0 < now - self.last_time <= .8:
            self.__init__(self.exercise)
        self.last_time = now
        if not points or len(points) < 29:
            self.value = None
            return False
        scale = max(image.shape[:2]) if hasattr(image, "shape") else 1
        row = np.zeros((29, 3))
        for joint in JOINTS[self.exercise]:
            for j in (joint, joint+1):
                p = points[j]
                if len(p) >= 3:
                    row[j] = (p[1]/scale, p[2]/scale, p[3] if len(p) > 3 else 1.)
        # Do not carry a result across a cut or an extended absence.
        sides = [s for s in (0, 1) if all(row[j+s, 2] >= .65 for j in JOINTS[self.exercise])]
        if not sides:
            self.value = None
            return False
        anchor = row[[11, 12, 23, 24], :2]
        if self.frames and (now - self.frames[-1][0] > .8 or
                            np.linalg.norm(anchor.mean(0)-self.anchor.mean(0)) > .4):
            self.frames.clear()
            self.value = None
        if self.frames and now - self.frames[-1][0] < .14:
            return False
        self.anchor = anchor
        self.frames.append((now, row))
        while self.frames and now - self.frames[0][0] >= 8:
            self.frames.popleft()
        return len(self.frames) >= 16 and now - self.frames[0][0] >= 4

    def vector(self):
        return features(self.exercise, [r for _, r in self.frames])

    def update(self, points, image, now):
        model = models().get(self.exercise)
        if not model:
            return None
        if not self.sample(points, image, now):
            return self.value
        if self.inferred is None or now - self.inferred >= .55 or not self.value:
            self.inferred = now
            vector = self.vector()
            self.value = None if vector is None else {
                "label": "good" if predict(model, vector) else "bad", "model": "form-v1"
            }
        return self.value
