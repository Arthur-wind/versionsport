"""Mendeley V3 full MP4, paired clean and occluded 7.5 Hz MediaPipe tracks.

CC BY 4.0 https://doi.org/10.17632/kgbb3yn47p.3 . Selection is fixed by source
filename and the audited clean manifest. Does not use repetition counts.
"""
import argparse
from concurrent.futures import ProcessPoolExecutor
import csv
import json
import os
from pathlib import Path
import re

import cv2
import numpy as np
from occlude_video import LAB, PoseDetector, box_for, quality, sha

ROOT = LAB / 'mendeley'
OUTPUT = LAB / 'motion-v2' / 'phone'
PATTERN = re.compile(r'subject_(014|019|020|021|022|023|024)_(squat|push_up)_good_(front|side|diagonal)\.mp4')
POLICY = 'phone-side-v1'


def detect(detector, image):
    detector.find_pose(image, draw=False)
    row = detector.find_position(image, draw=False)
    if not row:
        return np.zeros((33, 3), dtype=np.float32)
    return np.asarray(row, dtype=np.float32)[:, 1:4]


def extract(task):
    name, digest, out = task
    exercise = PATTERN.fullmatch(name).group(2)
    path = ROOT / 'videos' / name
    if sha(path) != digest:
        raise ValueError(f'SHA mismatch {path}')
    files = [out / stream / (path.stem + '.npz') for stream in ('clean', 'masked')]
    manifest = out / 'audit' / (path.stem + '.json')
    if manifest.exists():
        item = json.loads(manifest.read_text(encoding='utf-8'))
        if (item['policy'] != POLICY or item['sha256'] != digest
                or item['outputs'] != [sha(p) for p in files]):
            raise ValueError(f'Cache mismatch {name}')
        return item
    cv2.setNumThreads(1)
    os.chdir(path.parent)
    cap = cv2.VideoCapture(path.name)
    fps = cap.get(cv2.CAP_PROP_FPS)
    total = round(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    if not cap.isOpened() or fps != 15 or total < 1:
        raise ValueError((name, fps, total))
    baseline, masked = PoseDetector(), PoseDetector()
    tracks = np.zeros((2, (total + 1)//2, 33, 3), dtype=np.float32)
    boxes = {}
    frame = planned = 0
    try:
        while cap.grab():
            if frame % 2 == 0:
                ok, image = cap.retrieve()
                if not ok:
                    raise ValueError((name, frame))
                src_h, src_w = image.shape[:2]
                scale = 480. / max(src_w, src_h)
                image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
                h, w = image.shape[:2]
                i = frame // 2
                row = tracks[0, i] = detect(baseline, image)
                # Absolute time in [1.0,1.3) modulo 2 s. At 15 fps, every other
                # frame lands at 16/15 and 18/15 seconds within that interval.
                if 15 <= frame % 30 < 19.5:
                    planned += 1
                    box = box_for(row, exercise, w, h, (frame // 30) % 2)
                    if box:
                        boxes[i] = box
                        x0, y0, x1, y1, _ = box
                        image[y0:y1, x0:x1] = 24
                tracks[1, i] = detect(masked, image)
            frame += 1
    finally:
        cap.release()
        baseline.close()
        masked.close()
    if (frame != total or not np.isfinite(tracks).all()
            or not np.all((tracks[..., 2] >= 0) & (tracks[..., 2] <= 1))
            or not np.allclose(tracks[0, :8], tracks[1, :8], rtol=0, atol=.001)):
        raise ValueError(f'{name} length, prefix or detection failure')
    times = np.arange(0, frame, 2, dtype=np.float64) / fps
    for p, xyz in zip(files, tracks):
        tmp = p.with_suffix('.partial')
        with tmp.open('wb') as f:
            np.savez_compressed(f, points=xyz, times=times, width=w, height=h)
        tmp.replace(p)
    stats = quality(*tracks, boxes, w, h)
    stats['planned'] = planned
    item = dict(filename=name, sha256=digest, policy=POLICY, fps=fps, total=total,
                original_wh=[src_w, src_h], wh=[w, h], boxes=boxes, stats=stats,
                outputs=[sha(p) for p in files])
    manifest.write_text(json.dumps(item, separators=(',', ':')) + '\n', encoding='utf-8')
    print(name, total, 'frames,', len(times), 'sampled', len(boxes), 'masked', flush=True)
    return item


def tasks(out):
    with (ROOT / 'manifest_clean.csv').open(encoding='utf-8-sig') as f:
        rows = [r for r in csv.DictReader(f) if PATTERN.fullmatch(r['filename'])]
    if len(rows) != 39 or len({r['sha256'] for r in rows}) != 39:
        raise ValueError(f'Unexpected clean manifest ({len(rows)} records)')
    return [(r['filename'], r['sha256'], out.resolve()) for r in rows]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=OUTPUT)
    parser.add_argument('--workers', type=int, default=4, choices=range(1, 7))
    args = parser.parse_args()
    jobs = tasks(args.output)
    for sub in ('clean', 'masked', 'audit'):
        (args.output / sub).mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        items = list(pool.map(extract, jobs))
    print(len(items), 'videos', sum(r['total'] for r in items), 'raw frames',
          sum(r['stats']['frames'] for r in items), 'sampled',
          sum(r['stats']['masked'] for r in items), 'masked')
