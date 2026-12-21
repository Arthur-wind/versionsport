"""Frozen VersionSport before/after. All replays use the same cached MediaPipe tracks."""
import argparse
import csv
import hashlib
import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import numpy as np

from motion_replay import APP, LAB, fitness

ROOT = LAB / 'motion-v2'
OUT = APP / 'reports' / 'motion-v2'
SETS = ('repcount', 'phone', 'openpose', 'control')
VARIANTS = ('baseline', 'candidate', 'without_gap')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify(mode):
    version = 'baseline' if mode == 'baseline' else 'candidate'
    source = ROOT / version if version == 'baseline' else APP
    manifest = json.loads((ROOT / (version+'.json')).read_text(encoding='utf-8-sig'))
    for item in manifest:
        if sha(source / item['file']) != item['hash'].lower():
            raise ValueError(f"engine changed: {item['file']}")
    return source


def table(path):
    with path.open(encoding='utf-8-sig', newline='') as f:
        return list(csv.DictReader(f))


def phone_labels():
    a, b = [{r['id']: int(r['count']) for r in table(ROOT / path)}
            for path in ('annotator_a/counts.csv', 'annotator_b/labels.csv')]
    if len(a) != 39 or set(a) != set(b):
        raise ValueError('incomplete phone reference')
    # Reviewed before replay. Frames 139-163 are a stoop to reach down, not a complete squat.
    differences = {key: (a[key], b[key]) for key in a if a[key] != b[key]}
    if differences != {'subject_019_squat_good_front': (8, 7)}:
        raise ValueError('unexpected annotation revisions')
    return [dict(id=k, count=b[k], exercise='squat' if '_squat_' in k else 'pushup')
            for k in sorted(b)]


def paired_inputs(name):
    root = ROOT / name
    labels = table(root / 'labels.csv') if name == 'repcount' else phone_labels()
    if len(set(r['id'] for r in labels)) != (34 if name == 'repcount' else 39):
        raise ValueError('incomplete labels')
    for row in labels:
        stem = row['id']
        audit = json.loads((root / 'audit' / (stem + '.json')).read_text('utf-8'))
        for k, variant in enumerate(('clean', 'masked')):
            path = root / variant / (stem + '.npz')
            if sha(path) != audit['outputs'][k]:
                raise ValueError(path)
            with np.load(path, allow_pickle=False) as data:
                t, x = data['times'], data['points']
                size = int(data['width']), int(data['height'])
                if x.shape != (len(t), 33, 3) or not np.all(np.diff(t) > 0):
                    raise ValueError(path)
                if k:
                    if not np.array_equal(times, t) or shape != size:
                        raise ValueError('unpaired tracks')
                else:
                    times, shape = t, size
                yield (stem, variant, row['exercise'], int(row['count']), x, t, *size)
                # Additional software stress test. Short simultaneous losses on both sides
                # are applied to independent copies of the unmodified MediaPipe tracks.
                if k == 0:
                    gap = x.copy()
                    joint = 25 if row['exercise'] == 'squat' else 13
                    samples = (t % 2 >= 1.) & (t % 2 < 1.3)
                    gap[samples, joint:joint+2, 2] = 0.
                    yield (stem, 'joint_loss', row['exercise'], int(row['count']), gap, t, *size)


def inputs(dataset):
    if dataset in ('repcount', 'phone'):
        yield from paired_inputs(dataset)
    elif dataset == 'control':
        for kind, action in [('mmfit_rgb', 'jumping_jack'), ('mmfit_curl', 'bicep_curl')]:
            for path in sorted((ROOT / 'occluded' / action).glob('*.npz')):
                ref = LAB / kind / path.name
                audit = json.loads(path.with_suffix('.json').read_text('utf-8'))
                if sha(ref) != audit['config']['clean_sha256'] or sha(path) != audit['sha256']:
                    raise ValueError(path)
                for sample, file in [('clean', ref), ('masked', path)]:
                    with np.load(file, allow_pickle=False) as d:
                        yield (action+'_'+file.stem, sample, action, int(d['count']),
                               d['points'], d['times'], int(d['width']), int(d['height']))
    else:
        for name, _, ex, n, x, times, w, h in fitness(LAB, ['unseen_test'], False):
            for target in ('squat', 'pushup'):
                variant = 'original' if ex == target else 'wrong_exercise'
                yield (name+'_'+target, variant, target, n if ex == target else 0, x, times, w, h)


def run(mode):
    source = verify(mode)
    sys.path.insert(0, str(source))
    from exercise_analyzers import BaseRepAnalyzer
    from file_analyzer import FileAnalyzer
    from vision_core import PoseDetector
    for name in ('file_analyzer', 'motion_scoring', 'exercise_analyzers', 'vision_core'):
        if Path(sys.modules[name].__file__).resolve().parent != source:
            raise RuntimeError('unisolated engine')
    if mode == 'without_gap':
        # Sensitivity only. Disable the new torso continuity check, retain the old short-gap rule.
        BaseRepAnalyzer._supported_gap = lambda *args: False
    records = {}
    with (patch.object(PoseDetector, '__init__', return_value=None),
          patch.object(PoseDetector, 'find_pose', lambda self, img, draw: img),
          patch.object(PoseDetector, 'find_position', lambda self, img, draw: self.current)):
        for dataset in SETS:
            for stem, view, exercise, truth, points, times, w, h in inputs(dataset):
                if mode == 'without_gap' and view not in ('masked', 'joint_loss'):
                    continue
                analyzer = FileAnalyzer.analyzer_factories[exercise]()
                img = np.broadcast_to(np.uint8(0), (h, w, 3))
                peaks, returns = [], []
                visible = 0
                for t, row in zip(times, points):
                    analyzer.detector.current = [[i, *p] for i, p in enumerate(row.tolist())] if row.any() else []
                    result = analyzer.analyze(img, False, timestamp=float(t))
                    visible += int(result['pose_detected'])
                    if result['count'] > len(peaks):
                        peaks.append(analyzer.reps.peak_time)
                        returns.append(float(t))
                    if result['count'] != len(peaks):
                        raise RuntimeError('nonmonotone counter')
                key = '/'.join((dataset, view, stem))
                if key in records:
                    raise ValueError(key)
                records[key] = dict(action=exercise, truth=truth, peaks=peaks, returns=returns,
                                    frames=len(times), visible=visible)
            print(mode, dataset, len(records), flush=True)
    (ROOT / f'{mode}-out.json').write_text(json.dumps(records, allow_nan=False), 'utf-8')


def matches(events, labels, fps):
    # Each annotated cycle and observed extremum may be matched at most once.
    # Adjacent windows can share a boundary. Greedy earliest-ending interval wins.
    marks = json.loads(labels['cycle_bounds_json'])
    i = n = 0
    for start, end in zip(marks[::2], marks[1::2]):
        while i < len(events) and events[i]*fps < start-1e-6:
            i += 1
        if i < len(events) and events[i]*fps <= end+1e-6:
            i += 1
            n += 1
    return n


def summary(rows):
    result = {'clips': len(rows), 'truth': sum(r['truth'] for r in rows)}
    for version in ('before', 'after', 'without_gap'):
        if rows[0].get(version, '') == '':
            continue
        errors = [r[version]-r['truth'] for r in rows]
        absolute = sum(map(abs, errors))
        v = result[version] = dict(count=sum(r[version] for r in rows),
            absolute=absolute, mae=round(absolute/len(errors), 5),
            exact=errors.count(0), within_one=sum(abs(e) <= 1 for e in errors),
            deficit=-sum(min(e, 0) for e in errors), excess=sum(max(e, 0) for e in errors))
        if version+'_matches' in rows[0]:
            tp = sum(r[version+'_matches'] for r in rows)
            v.update(tp=tp, missed=result['truth']-tp, extra=v['count']-tp,
                     recall=round(tp/result['truth'], 5),
                     precision=round(tp/v['count'], 5) if v['count'] else None)
    gains = [abs(r['before']-r['truth']) - abs(r['after']-r['truth']) for r in rows]
    result['better_same_worse'] = [sum(d > 0 for d in gains), gains.count(0), sum(d < 0 for d in gains)]
    if 'before_matches' in rows[0]:
        # Descriptive sensitivity to resampling whole clips, not independent people or frames.
        sample = np.random.default_rng(903).choice(gains, (10000, len(gains))).mean(axis=1)
        result['paired_mae_gain_clip_percentiles'] = np.percentile(sample, [2.5, 97.5]).round(4).tolist()
    return result


def aggregate():
    for mode in ('baseline', 'candidate'):
        verify(mode)
    OUT.mkdir(parents=True, exist_ok=True)
    before, after, no_gap = [json.loads((ROOT / f'{v}-out.json').read_text('utf-8')) for v in VARIANTS]
    if before.keys() != after.keys() or len(before) != 433 or len(no_gap) != 171:
        raise ValueError('incomplete comparison')
    results = {}
    labels = {r['id']: r for r in table(ROOT / 'repcount' / 'labels.csv')}
    for dataset in SETS:
        rows = []
        for key in sorted(before):
            origin, view, stem = key.split('/')
            if dataset != origin:
                continue
            first = before[key]
            row = dict(id=stem, view=view, exercise=first['action'], truth=first['truth'], frames=first['frames'])
            if dataset == 'repcount':
                audit = json.loads((ROOT / dataset / 'audit' / (stem+'.json')).read_text('utf-8'))
                row['source_type'] = labels[stem]['action_type']
            for variant, records in [('before', before), ('after', after), ('without_gap', no_gap)]:
                if key not in records:
                    continue
                r = records[key]
                if any(first[f] != r[f] for f in ('truth', 'action', 'frames')):
                    raise ValueError(key)
                row[variant] = len(r['peaks'])
                if dataset == 'repcount':
                    row[variant+'_matches'] = matches(r['peaks'], labels[stem], audit['fps'])
            rows.append(row)
        with (OUT / (dataset+'.csv')).open('w', encoding='utf-8', newline='') as f:
            writer = csv.DictWriter(f, list(dict.fromkeys(k for r in rows for k in r)), lineterminator='\n')
            writer.writeheader()
            writer.writerows(rows)
        for view in sorted(set(r['view'] for r in rows)):
            group = [r for r in rows if r['view'] == view]
            report = {'total': summary(group)}
            for action in sorted(set(r['exercise'] for r in group)):
                report[action] = summary([r for r in group if r['exercise'] == action])
            results[dataset+'/'+view] = report
            print(dataset, view, report['total'])
    (OUT / 'metrics.json').write_text(json.dumps(results, indent=2)+'\n', 'utf-8')
    locked = {key: json.loads((ROOT / (key+'.json')).read_text('utf-8-sig'))
              for key in ('candidate', 'baseline')}
    (OUT / 'engines.json').write_text(json.dumps(locked, indent=2)+'\n', 'utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', choices=VARIANTS)
    parser.add_argument('--summarize', action='store_true')
    args = parser.parse_args()
    if args.engine:
        run(args.engine)
    else:
        if not args.summarize:
            for v in VARIANTS:
                subprocess.run([sys.executable, '-B', __file__, '--engine', v], check=True)
        aggregate()
