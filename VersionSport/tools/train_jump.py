"""Weakly supervised fit of a monotonic peak detector using labelled set counts."""
import itertools
import json
import sys

import numpy as np
from motion_replay import APP, LAB, fitness

sys.path.insert(0, str(APP))
from exercise_analyzers import JumpingJackAnalyzer, _CaptureIssue, _anchors, _same_view
from motion_scoring import Repetitions


def sequences(part):
    # Geometry is independent of the fitted thresholds. Cache it outside the grid search.
    analyzer = object.__new__(JumpingJackAnalyzer)
    for name, _, _, n, xyz, times, w, h in fitness(LAB, [part], True):
        image = np.broadcast_to(np.uint8(0), (h, w, 3))
        frames = []
        for row, t in zip(xyz, times):
            points = [[j, *p] for j, p in enumerate(row.tolist())] if row.any() else []
            try:
                pose = analyzer.measure(image, points, False)
                frames.append((float(t), pose, _anchors(image, points, pose.sides) if pose else None, False))
            except _CaptureIssue as issue:
                quality = analyzer.joints.quality(issue.status, image, points)
                brief = quality["reason"] == "occluded" and len(quality["missing"]) == 1
                frames.append((float(t), None, None, brief))
        yield name, n, frames


def error(data, thresholds):
    errors = []
    for name, truth, frames in data:
        reps = Repetitions("jumping_jack")
        reps.jump_model = thresholds
        anchor = {}
        for t, pose, current, brief in frames:
            if pose is None or (reps.start and not _same_view(anchor, current)):
                if brief:
                    reps.miss(t)
                else:
                    reps.interrupt()
                continue
            reps.observe(pose, t)
            if not reps.rejected:
                anchor = current
        errors.append(reps.summary.count - truth)
    return sum(map(abs, errors)), sum(max(0, e) for e in errors), sum(e != 0 for e in errors)


def main():
    train = list(sequences("train"))
    val = list(sequences("val"))
    choices = itertools.product((105, 110, 115, 120, 125, 130),
                                (1.4, 1.5, 1.6, 1.7, 1.8), (2.25, 2.5, 2.75, 3., 3.25))
    # Minimize total absolute count error, overcounts and non-exact sets in that order.
    # Ties prefer the more conservative operating point. Validation is a pass/fail gate.
    best, thresholds = min((error(train, t), tuple(-x for x in t)) for t in choices)
    thresholds = tuple(-x for x in thresholds)
    val_score = error(val, thresholds)
    report = dict(version="jump-v1", source="10.5281/zenodo.7672767", thresholds=thresholds,
                  train=[len(train), error(train, None), best],
                  val=[len(val), error(val, None), val_score])
    print(report)
    if best[0] >= report['train'][1][0] or val_score[0] >= report['val'][1][0]:
        raise ValueError("no improvement on training and validation")
    folder = APP / 'models'
    folder.mkdir(exist_ok=True)
    (folder / 'jump-v1.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
