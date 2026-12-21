"""Paired replay. Run baseline and candidate in separate interpreters."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import sys
from unittest.mock import patch

import numpy as np

from mmfit_data import EXERCISES, SPLITS, load_workout
from pose_cache import split

APP = Path(__file__).resolve().parents[1]
LAB = APP.parent / ".vs-motion-lab"
EX = {"push_up": "pushup", "shoulder": "shoulder_press", "bicep_curl": "bicep_curl", "squat": "squat"}


def phone(root, parts):
    with (root / "manifest_clean.csv").open(encoding="utf-8-sig") as f:
        for item in csv.DictReader(f):
            stem = Path(item['filename']).stem
            _, number, rest = stem.split('_', 2)
            exercise, label, view = rest.rsplit('_', 2)
            group = split(int(number))
            if group in parts:
                with np.load(root / "poses8s" / (stem + ".npz"), allow_pickle=False) as data:
                    yield (stem, group, EX[exercise], int(label == 'good'), data['points'],
                           data['times'], int(data['width']), int(data['height']))


def fitness(lab, parts, rgb, curl=False):
    for group in parts:
        for workout in SPLITS[group]:
            frames, x, labels = load_workout(lab / "mmfit", workout)
            idx = 0
            for start, end, truth, name in labels:
                if name not in EXERCISES:
                    continue
                ex = EXERCISES[name]
                if rgb:
                    if ex != ('bicep_curl' if curl else 'jumping_jack'):
                        continue
                    stem = f"{workout}_{idx}"
                    idx += 1
                    cache = 'mmfit_curl' if curl else 'mmfit_rgb'
                    with np.load(lab / cache / (stem + ".npz"), allow_pickle=False) as data:
                        assert int(data['count']) == truth
                        yield stem, group, ex, truth, data['points'], data['times'], int(data['width']), int(data['height'])
                else:
                    # Absolute IDs, 30 fps. Use the same context as for the RGB clips.
                    sel = np.flatnonzero((frames >= start-18) & (frames <= end+18) & ((frames-start) % 3 == 0))
                    yield f'{workout}_{start}', group, ex, truth, x[sel], (frames[sel]-start+18) / 30, 1280, 720


def replay(factory, points, times, w, h):
    analyzer = factory()
    image = np.broadcast_to(np.uint8(0), (h, w, 3))
    valid = 0
    last = None
    for row, t in zip(points, times):
        analyzer.detector.current = [[i, *p] for i, p in enumerate(row.tolist())] if row.any() else []
        last = analyzer.analyze(image, False, timestamp=float(t))
        valid += int(last["pose_detected"])
    summary = (last or {}).get("summary") or {}
    return summary.get('final_count', 0), summary.get('avg_score'), valid, (last or {}).get('form_review')


def run(args):
    source = LAB / 'baseline' if args.before else APP
    if args.before:
        for entry in json.loads((source / 'manifest.json').read_text(encoding='utf-8-sig')):
            sha = hashlib.sha256((source / entry['file']).read_bytes()).hexdigest()
            if sha.lower() != entry['Hash'].lower():
                raise ValueError("baseline changed")
    sys.path.insert(0, str(source))
    from file_analyzer import FileAnalyzer
    from vision_core import PoseDetector
    import exercise_analyzers
    assert Path(exercise_analyzers.__file__).resolve().parent == source
    samples = (phone(LAB / 'mendeley', args.parts) if args.dataset == 'phone'
               else fitness(LAB, args.parts, args.dataset in ('rgb', 'curl'), args.dataset == 'curl'))
    with (patch.object(PoseDetector, '__init__', return_value=None),
          patch.object(PoseDetector, 'find_pose', lambda self, img, draw: img),
          patch.object(PoseDetector, 'find_position', lambda self, img, draw: self.current),
          args.out.open('w', encoding='utf-8', newline='') as output):
        writer = csv.writer(output)
        writer.writerow(('id', 'split', 'exercise', 'truth', 'frames', 'valid', 'count', 'score', 'form'))
        for name, group, ex, truth, points, times, w, h in samples:
            if args.dataset == 'negative':
                for action in ('jumping_jack', 'bicep_curl'):
                    if action == ex:
                        continue
                    n, _, valid, _ = replay(FileAnalyzer.analyzer_factories[action], points, times, w, h)
                    writer.writerow((name+'_'+action, group, action, 0, len(times), valid, n, '', ''))
                continue
            n, score, valid, form = replay(FileAnalyzer.analyzer_factories[ex], points, times, w, h)
            writer.writerow((name, group, ex, truth, len(times), valid, n, score,
                             int(form['label'] == 'good') if form else None))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('dataset', choices=('openpose', 'rgb', 'curl', 'phone', 'negative'))
    parser.add_argument('out', type=Path)
    parser.add_argument('parts', nargs='+', choices=tuple(SPLITS) + ('test',))
    parser.add_argument('--before', action='store_true')
    run(parser.parse_args())
