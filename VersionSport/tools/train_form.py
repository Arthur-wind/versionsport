"""Fit per-exercise form classifiers on participant-disjoint Mendeley clips."""
from collections import Counter, defaultdict
import json
import sys

import numpy as np
from sklearn.ensemble import ExtraTreesClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import balanced_accuracy_score
from sklearn.preprocessing import StandardScaler

from motion_replay import APP, LAB, phone

sys.path.insert(0, str(APP))
from form_review import FormWindow, MODEL, predict


def data():
    windows = defaultdict(list)
    counts = Counter()
    for name, part, exercise, y, xyz, t, w, h in phone(LAB / "mendeley", ('train', 'val')):
        counts[exercise, part] += 1
        window = FormWindow(exercise)
        img = np.broadcast_to(np.uint8(0), (h, w, 3))
        for row, now in zip(xyz, t):
            ok = window.sample([[i, *p] for i, p in enumerate(row.tolist())], img, float(now))
        vector = window.vector() if ok else None
        if vector is not None:
            windows[exercise, part].append((vector, y, name))
    return windows, counts


def fit(kind, x, y):
    if kind == 'linear':
        scale = StandardScaler().fit(x)
        clf = LogisticRegression(C=.05, max_iter=500, class_weight="balanced")
        clf.fit(scale.transform(x), y)
        weights = clf.coef_[0] / scale.scale_
        return dict(kind=kind, weights=weights.tolist(), intercept=float(clf.intercept_[0]-scale.mean_@weights))
    clf = ExtraTreesClassifier(n_estimators=64, min_samples_leaf=2, max_depth=6,
                               class_weight="balanced", random_state=42).fit(x, y)
    trees = []
    for estimator in clf.estimators_:
        tree = estimator.tree_
        nodes = []
        for i in range(tree.node_count):
            if tree.children_left[i] == -1:
                nodes.append([round(float(tree.value[i, 0, 1] / tree.value[i, 0].sum()), 8)])
            else:
                nodes.append([int(tree.feature[i]), round(float(tree.threshold[i]), 9),
                              int(tree.children_left[i]), int(tree.children_right[i])])
        trees.append(nodes)
    return dict(kind=kind, trees=trees)


def main():
    windows, counts = data()
    report, models = {}, {}
    for exercise in sorted(set(e for e, _ in counts)):
        x, y, _ = zip(*windows[exercise, 'train'])
        val, truth, _ = zip(*windows[exercise, 'val'])
        candidates = {k: fit(k, x, y) for k in ('linear', 'trees')}
        acc = {k: round(balanced_accuracy_score(truth, [int(predict(m, v)) for v in val]), 5)
               for k, m in candidates.items()}
        best = max(acc, key=acc.get)
        # Declare the deployment gate before checking the held-out split.
        selected = best if acc[best] >= .60 else None
        if selected:
            models[exercise] = candidates[best]
        report[exercise] = dict(train=[len(y), counts[exercise, 'train']],
                                val=[len(truth), counts[exercise, 'val']],
                                val_balanced_accuracy=acc, selected=selected)
        print(exercise, report[exercise])
    MODEL.parent.mkdir(exist_ok=True)
    MODEL.write_text(json.dumps(dict(version="form-v1", source="10.17632/kgbb3yn47p.3",
                                     selection=report, models=models),
                                allow_nan=False, separators=(',', ':')) + '\n', encoding='utf-8')


if __name__ == "__main__":
    main()
