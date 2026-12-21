"""Local evaluation-only subset of RepCountA (Hu et al., TransRAC).

https://svip-lab.github.io/dataset/RepCount_dataset.html
https://huggingface.co/datasets/lmms-lab-eval/repcounta-lance
Use the immutable test split. No remote code or model weights are loaded.
Requires local PyAV, pylance and pyarrow for the video and dataset readers.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
import hashlib
import io
import json
from pathlib import Path
import sys
import time

import requests

APP = Path(__file__).resolve().parents[1]
ROOT = APP.parent / '.vs-motion-lab' / 'motion-v2' / 'repcount'
COMMIT = 'ae2e0b0496124d900d4e54a8e92f7ec15a292afd'
BASE = 'https://huggingface.co/datasets/lmms-lab-eval/repcounta-lance/resolve/' + COMMIT + '/data/test.lance/'
MIRROR = ('https://huggingface.co/datasets/lmms-lab-eval/repcount/resolve/'
          'd4c2ad3df38dfef3d1fca6f7b3fdfad6a38128e5/test.jsonl')
BLOB = 'data/1000011111011000011110100400704ccbab044ab748412ca1.lance'
BLOB_SHA = '7d09678c56113d421a5022f3e1770b88003218d50698a4e1d880ecc9537bac10'
SIZE = 1_486_651_758
FILES = {
    '_versions/18446744073709551614.manifest': '52ecc39d535aa5a33606ea22c36762ea05704f3b',
    '_transactions/0-c8fa64e6-faa9-46ae-b01d-571701b0ef92.txn': '8e07eda3c5f8b30a9c13adecb2722e1d4819766a'
}


def get_range(start, stop):
    bounds = f'{start}-{stop-1}'
    for attempt in range(4):
        try:
            with requests.get(BASE + BLOB, headers={'Range': 'bytes=' + bounds},
                              stream=True, timeout=(15, 90)) as r:
                if r.status_code == 403:
                    raise ValueError('access denied')
                r.raise_for_status()
                if r.status_code != 206 or r.headers.get('Content-Range') != f'bytes {bounds}/{SIZE}':
                    raise ValueError(f'bad range {bounds}: {r.status_code}')
                result = r.content
                if len(result) == stop - start:
                    return result
        except requests.RequestException as exc:
            if attempt == 3:
                raise RuntimeError(f'could not download {bounds}') from exc
        time.sleep(2 ** attempt)
    raise ValueError(f'truncated range {bounds}')


def verify_source(root, download=False):
    ds = root / 'test.lance'
    for name, oid in FILES.items():
        path = ds / name
        if path.exists():
            data = path.read_bytes()
        elif download:
            response = requests.get(BASE + name, timeout=30)
            response.raise_for_status()
            data = response.content
        else:
            raise FileNotFoundError(path)
        if hashlib.sha1(f'blob {len(data)}\0'.encode() + data).hexdigest() != oid:
            raise ValueError(f'bad metadata: {name}')
        if not path.exists():
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_bytes(data)
    block = 16 * 1024**2
    path = ds / BLOB
    temp = path.with_suffix('.partial')
    done = root / 'downloaded.txt'
    if not path.exists() and download:
        path.parent.mkdir(exist_ok=True, parents=True)
        has = set(map(int, done.read_text().split())) if temp.exists() and done.exists() else set()
        intervals = [(s, min(s + block, SIZE)) for s in range(0, SIZE, block) if s not in has]
        temp.touch(exist_ok=True)
        with ThreadPoolExecutor(max_workers=4) as pool:
            def one(pair):
                a, b = pair
                payload = get_range(a, b)
                with temp.open('r+b') as part:
                    part.seek(a)
                    part.write(payload)
                return a
            jobs = [pool.submit(one, pair) for pair in intervals]
            for i, future in enumerate(as_completed(jobs)):
                try:
                    start = future.result()
                except Exception:
                    for job in jobs:
                        job.cancel()
                    raise
                with done.open('a', encoding='ascii') as progress:
                    progress.write(str(start) + '\n')
                print('block', i + 1, '/', len(jobs), 'at', start, flush=True)
    source = temp if download and not path.exists() else path
    with source.open('rb') as data:
        if source.stat().st_size != SIZE or hashlib.file_digest(data, 'sha256').hexdigest() != BLOB_SHA:
            raise ValueError('bad Lance checksum')
    if not path.exists():
        temp.replace(path)
    print('verified', BLOB_SHA, flush=True)


ACTIONS = {'squat': 'squat', 'squant': 'squat', 'push_up': 'pushup', 'pushups': 'pushup'}
POLICY = 'repcount-7.5-side-v1'
MIRROR_SHA = 'bbdafa6c81af396465b3e4a20c3d24a058a9d116fa67fa2dd91082eb5599fe3d'


def select(root, dataset, download=False):
    other = root / 'mirror.jsonl'
    if not other.exists() and download:
        r = requests.get(MIRROR, timeout=60)
        r.raise_for_status()
        other.write_bytes(r.content)
    if hashlib.sha256(other.read_bytes()).hexdigest() != MIRROR_SHA:
        raise ValueError('secondary annotation mirror changed')
    index = {item['video_id']: item for item in
             map(json.loads, other.read_text(encoding='utf8').splitlines())}
    cols = ['video_id', 'source_name', 'split', 'action_type', 'count',
            'cycle_bounds_json', 'video_size_bytes']
    items = dataset.to_table(columns=cols).to_pylist()
    if len(items) != 152 or len(index) != len(items):
        raise ValueError('invalid test size')
    result = []
    for i, item in enumerate(items):
        v = item['video_id']
        if item['split'] != 'test' or v not in index or not v.replace('_', '').isalnum():
            raise ValueError('invalid ID in test split')
        action = item['action_type']
        if action not in ACTIONS:
            continue
        truth = item['count']
        bounds = json.loads(item['cycle_bounds_json'])
        if (not isinstance(truth, int) or truth < 1 or index[v]['count'] != truth
                or ACTIONS.get(index[v]['action_type']) != ACTIONS[action]
                or len(bounds) != 2 * truth or min(bounds) < 0 or sorted(bounds) != bounds
                or any(a >= b for a, b in zip(bounds[::2], bounds[1::2]))):
            raise ValueError(f'disagreement in label for {v}')
        result.append(dict(id=v, exercise=ACTIONS[action], count=truth,
                           action_type=action, index=i, source_name=item['source_name'],
                           video_size_bytes=item['video_size_bytes'], markers=len(bounds),
                           cycle_bounds_json=item['cycle_bounds_json']))
    if len(result) != 34 or len(set(item['id'] for item in result)) != len(result):
        raise ValueError('invalid or duplicate test IDs')
    stream = io.StringIO(newline='')
    out = csv.DictWriter(stream, fieldnames=list(result[0]))
    out.writeheader()
    out.writerows(result)
    dest = root / 'labels.csv'
    expected = stream.getvalue().encode('utf8')
    if dest.exists() and dest.read_bytes() != expected:
        raise ValueError('existing labels.csv differs from the pinned source')
    if not dest.exists():
        dest.write_bytes(expected)
    return result


def process(task):
    import cv2
    import numpy as np
    from occlude_video import PoseDetector, av, box_for, quality, sha

    root, item, media = task
    v = item['id']
    digest = hashlib.sha256(media).hexdigest()
    if len(media) != item['video_size_bytes'] or media[4:8] != b'ftyp':
        raise ValueError(f'invalid video {v}')
    files = [root / stream / (v + '.npz') for stream in ('clean', 'masked')]
    audit = root / 'audit' / (v + '.json')
    if audit.exists():
        old = json.loads(audit.read_text(encoding='utf8'))
        if old['policy'] != POLICY or old['sha256'] != digest or old['outputs'] != [sha(p) for p in files]:
            raise ValueError(f'cache changed {v}')
        return old
    cv2.setNumThreads(1)
    detectors = [PoseDetector(), PoseDetector()]
    rows = [[], []]
    times, boxes = [], {}
    planned = decoded = 0
    try:
        with av.open(io.BytesIO(media), mode='r', format='mp4') as data:
            stream = data.streams.video[0]
            stream.codec_context.thread_count = 1
            total = int(stream.frames or 0)
            fps = float(stream.average_rate)
            if not 7.5 <= fps <= 120:
                raise ValueError(f'{v} invalid nominal fps {fps}')
            for frame in data.decode(stream):
                if not decoded:
                    origin = frame.pts
                decoded += 1
                # Nearest frame to the next 7.5 Hz sample. Keep the real source PTS.
                t = float((frame.pts - origin) * frame.time_base)
                i = len(times)
                if t + .5 / fps + 1e-9 < i / 7.5:
                    continue
                times.append(t)
                image = frame.to_ndarray(format='bgr24')
                src_h, src_w = image.shape[:2]
                scale = 480.0 / max(src_w, src_h)
                image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
                h, w = image.shape[:2]
                for which, detector in enumerate(detectors):
                    if which == 1 and 1.0 <= t % 2 < 1.3:
                        planned += 1
                        box = box_for(rows[0][-1], item['exercise'], w, h, int(t // 2) % 2)
                        if box:
                            boxes[i] = box
                            x0, y0, x1, y1, _ = box
                            image[y0:y1, x0:x1] = 24
                    detector.find_pose(image, draw=False)
                    position = detector.find_position(image, draw=False)
                    points = (np.asarray(position, np.float32)[:, 1:4] if position
                              else np.zeros((33, 3), np.float32))
                    rows[which].append(points)
    finally:
        for detector in detectors:
            detector.close()
    tracks = np.asarray(rows, dtype=np.float32)
    times = np.asarray(times, dtype=np.float64)
    if (not len(times) or not (np.diff(times) > 0).all() or (total and decoded != total)
            or not np.isfinite(tracks).all() or not np.all((tracks[..., 2] >= 0) & (tracks[..., 2] <= 1))
            or not np.allclose(tracks[0, times < 1], tracks[1, times < 1], rtol=0, atol=.001)):
        raise ValueError(f'pose cache validation failed for {v}')
    for path, array in zip(files, tracks):
        tmp = path.with_suffix('.partial')
        with tmp.open('wb') as f:
            np.savez_compressed(f, points=array, times=times, width=w, height=h)
        tmp.replace(path)
    stats = quality(*tracks, boxes, w, h)
    stats['planned'] = planned
    result = dict(id=v, sha256=digest, policy=POLICY, fps=fps, decoded=decoded,
                  original_wh=[src_w, src_h], wh=[w, h], boxes=boxes, stats=stats,
                  outputs=[sha(path) for path in files])
    audit.write_text(json.dumps(result, separators=(',', ':')) + '\n', encoding='utf8')
    print(v, 'sampled', len(times), 'masked', len(boxes), flush=True)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--download', action='store_true')
    parser.add_argument('--workers', type=int, choices=range(1,7), default=4)
    args = parser.parse_args()
    root = args.root.resolve()
    verify_source(root, args.download)
    sys.path.insert(0, str(root / 'deps'))
    import lance
    dataset = lance.dataset(str(root / 'test.lance'))
    items = select(root, dataset, args.download)
    for folder in ('audit', 'clean', 'masked'):
        (root / folder).mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        def tasks():
            for row in items:
                with dataset.take_blobs('video_blob', indices=[row['index']])[0] as media:
                    yield root, row, media.read()
        results = list(pool.map(process, tasks()))
    for row, audit in zip(items, results):
        if row['id'] != audit['id'] or json.loads(row['cycle_bounds_json'])[-1] > audit['decoded']:
            raise ValueError(f"invalid cycle markers for {row['id']}")
    if len(set(item['sha256'] for item in results)) != len(results):
        raise ValueError('duplicated videos')
    print('verified clips', len(results), flush=True)


if __name__ == '__main__':
    main()
