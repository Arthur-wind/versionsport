"""Weakly supervised fit on MM-Fit train sets only. Validation is a separate check."""
import json
import sys
from unittest.mock import patch

import numpy as np
from motion_replay import APP, LAB, fitness

sys.path.insert(0, str(APP))
from file_analyzer import FileAnalyzer
from vision_core import PoseDetector

EXERCISES = ('squat', 'pushup')
CANDIDATES = {'squat': (.63, .66, .69, .72, .75, .78),
              'pushup': (.32, .36, .40, .44, .48, .52)}


def measure(exercise, data, depths):
    # Cache angle measurements across the grid. The same set of preferred sides
    # can produce the same raw measurement at a given frame, but no phase state is shared.
    import copy
    cls = FileAnalyzer.analyzer_factories[exercise]
    image = np.broadcast_to(np.uint8(0), (720, 1280, 3))
    counts = []
    for name, truth, raw, times in data:
        rows = [[[i, *p] for i, p in enumerate(row.tolist())] if row.any() else [] for row in raw]
        cache = {}
        result = []
        for depth in depths:
            analyzer = cls()
            analyzer.reps.depth = depth
            original = analyzer.measure
            def cached(img, points, draw):
                start = analyzer.reps.start
                key = (index, analyzer.reps.sides, start.front if start else None)
                if key not in cache:
                    cache[key] = original(img, points, draw)
                return copy.copy(cache[key])
            analyzer.measure = cached
            for index, (row, t) in enumerate(zip(rows, times)):
                analyzer.detector.current = row
                analyzer.analyze(image, False, timestamp=float(t))
            result.append(analyzer.reps.summary.count)
        counts.append((name, truth, result))
    return counts


def stats(rows, index):
    diff = [row[index] - truth for _, truth, row in rows]
    return dict(absolute=sum(map(abs, diff)), excess=sum(max(0, n) for n in diff),
                exact=diff.count(0), sets=len(rows), truth=sum(r[1] for r in rows))


def fit(ex, split, depths):
    samples = [(name, n, x, ts) for name, _, action, n, x, ts, _, _ in fitness(LAB, [split], False)
               if action == ex]
    rows = measure(ex, samples, depths)
    scores = [stats(rows, i) for i in range(len(depths))]
    for d, result in zip(depths, scores):
        print(ex, split, d, result, flush=True)
    return scores


def train():
    model = {'version': 'strength-v2', 'source': '10.1145/3432701', 'fit': {}}
    with (patch.object(PoseDetector, '__init__', return_value=None),
          patch.object(PoseDetector, 'find_pose', lambda self, img, draw: img),
          patch.object(PoseDetector, 'find_position', lambda self, img, draw: self.current)):
        for ex in EXERCISES:
            depths = CANDIDATES[ex]
            scores = fit(ex, 'train', depths)
            # Absolute count error plus an extra penalty for overcounting.
            # Prefer deeper, more conservative thresholds for equal costs.
            def cost(i):
                row = scores[i]
                return row['absolute'] + row['excess'], -row['exact'], -depths[i]
            best = min(range(len(depths)), key=cost)
            model[ex] = depths[best]
            val = fit(ex, 'val', [depths[best]])[0]
            model['fit'][ex] = {'train': scores[best], 'validation': val}
    path = APP / 'models' / 'strength-v2.json'
    path.write_text(json.dumps(model, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    train()
