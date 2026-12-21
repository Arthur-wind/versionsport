"""Audit paired outcomes. Does not fit the candidate or modify its weights."""
import argparse
from collections import Counter
import csv
import hashlib
import json
from pathlib import Path
import subprocess
import sys

from motion_replay import APP, LAB

OUT = APP / 'reports' / 'motion-v1'
TESTS = {'openpose': 82, 'negative': 139, 'rgb': 12, 'curl': 13, 'phone': 146}


def replay_all():
    for dataset in TESTS:
        for i in (0, 1):
            cmd = [sys.executable, '-B', str(APP / 'tools' / 'motion_replay.py'), dataset,
                   str(LAB / f'{dataset}{i}.csv'), 'test' if dataset == 'phone' else 'unseen_test']
            subprocess.run(cmd + ([] if i else ['--before']), check=True)
    subprocess.run([sys.executable, '-B', str(APP / 'tools' / 'motion_replay.py'), 'phone',
                    str(LAB / 'phone-dev-old.csv'), 'train', 'val', '--before'], check=True)


def read(name):
    with (LAB / f'{name}.csv').open(encoding='utf-8') as f:
        return list(csv.DictReader(f))


def paired(dataset):
    a, b = read(dataset + '0'), read(dataset + '1')
    if len(a) != TESTS[dataset] or len(a) != len(b) or len(set(r['id'] for r in a)) != len(a):
        raise ValueError(f'wrong size or duplicate key in {dataset}')
    for x, y in zip(a, b):
        assert all(x[k] == y[k] for k in ('id', 'exercise', 'truth', 'split', 'frames'))
        assert x['split'] == ('test' if dataset == 'phone' else 'unseen_test')
        yield x, y


def counts(rows):
    truth = sum(int(a['truth']) for a, b in rows)
    result = dict(sets=len(rows), truth=truth)
    for k, v in enumerate(('before', 'after')):
        errors = [int(r[k]['count']) - int(r[0]['truth']) for r in rows]
        absolute = sum(map(abs, errors))
        result[v] = dict(count=truth + sum(errors), absolute_error=absolute,
                         mae=round(absolute / len(rows), 5), exact=errors.count(0),
                         within_one=sum(abs(e) <= 1 for e in errors),
                         over=sum(max(0, e) for e in errors), under=sum(max(0, -e) for e in errors))
    return result


def calibrate(exercise):
    # Sensitivity analysis for the old continuous score, trained without test labels.
    train = [r for r in read('phone-dev-old') if r['exercise'] == exercise and r['split'] == 'train' and r['score']]
    def loss(cut):
        bad = [int((float(r['score']) >= cut) != int(r['truth'])) for r in train]
        return sum(bad), abs(cut - 70)
    return min(range(101), key=loss)


def form(rows, thresholds):
    total = {}
    for title, sample in [('all', rows), ('paired', [(a, b) for a, b in rows if a['score'] and b['form']])]:
        entry = {'clips': len(sample)}
        for v in ('score70', 'score_calibrated', 'after'):
            confusion = Counter()
            for a, b in sample:
                guess = (b['form'] if v == 'after' else
                         int(float(a['score']) >= (70 if v == 'score70' else thresholds[a['exercise']]))
                         if a['score'] else '')
                if guess != '':
                    confusion[int(a['truth']), int(guess)] += 1
            n = sum(confusion.values())
            entry[v] = dict(valid=n, correct=confusion[0, 0] + confusion[1, 1],
                            tn=confusion[0, 0], fp=confusion[0, 1], fn=confusion[1, 0], tp=confusion[1, 1])
        total[title] = entry
    return total


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--replay', action='store_true')
    if parser.parse_args().replay:
        replay_all()
    OUT.mkdir(parents=True, exist_ok=True)
    model = json.loads((APP / 'models' / 'form-v1.json').read_text('utf-8'))
    cuts = {e: calibrate(e) for e in model['models']}
    results = dict(score_thresholds=cuts)
    results['video'] = counts(list(paired('rgb')) + list(paired('curl')))
    print('video', results['video'])
    for name in TESTS:
        rows = list(paired(name))
        with (OUT / f'{name}.csv').open('w', encoding='utf-8', newline='') as f:
            out = csv.writer(f, lineterminator='\n')
            out.writerow(['id', 'exercise', 'truth', 'frames', 'before_score', 'after_review', 'active']
                         if name == 'phone' else ['id', 'exercise', 'truth', 'frames', 'before', 'after'])
            for a, b in rows:
                out.writerow([a['id'], a['exercise'], a['truth'], a['frames']] +
                             ([a['score'], b['form'], int(a['exercise'] in cuts)] if name == 'phone'
                              else [a['count'], b['count']]))
        if name == 'phone':
            rows = [(a, b) for a, b in rows if a['exercise'] in cuts]
        results[name] = {}
        for ex in ['total'] + sorted(set(a['exercise'] for a, _ in rows)):
            group = [(a, b) for a, b in rows if ex in ('total', a['exercise'])]
            results[name][ex] = form(group, cuts) if name == 'phone' else counts(group)
        print(name, results[name]['total'])
    results['baseline'] = {r['file']: r['Hash'].lower() for r in
                           json.loads((LAB / 'baseline' / 'manifest.json').read_text('utf-8-sig'))}
    for name, digest in results['baseline'].items():
        if hashlib.sha256((LAB / 'baseline' / name).read_bytes()).hexdigest() != digest:
            raise ValueError(f'changed baseline file: {name}')
    paths = [APP / f for f in results['baseline']] + [APP / 'form_review.py'] + sorted((APP / 'models').glob('*-v1.json'))
    results['candidate'] = {p.relative_to(APP).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}
    (OUT / 'metrics.json').write_text(json.dumps(results, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
