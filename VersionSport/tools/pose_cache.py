"""Cache real MediaPipe detections once for paired Mendeley replay."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import os
from pathlib import Path
import sys

import numpy as np

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
FPS = 5
SECONDS = 8


def split(subject):
    # Keep IDs connected by duplicate source files in the same partition.
    if subject in {14, 19, 20, 21, 22, 23, 24}:
        return 'test'
    if subject in {15, 17, 18, 26}:
        return 'val'
    if 1 <= subject <= 13 or subject == 16:
        return 'train'
    raise ValueError(subject)


def extract(source):
    import cv2
    from vision_core import PoseDetector

    cv2.setNumThreads(1)
    path = Path(source)
    out = path.parents[1] / 'poses8s' / (path.stem + '.npz')
    os.chdir(path.parent)
    cap = cv2.VideoCapture(path.name)
    fps = cap.get(cv2.CAP_PROP_FPS)
    total = round(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    if not cap.isOpened() or not 0 < fps < 120:
        raise RuntimeError(source)
    detector = PoseDetector()
    start = max(0, round((total - fps * SECONDS) / 2))
    if start and not cap.set(cv2.CAP_PROP_POS_FRAMES, start):
        raise RuntimeError(('seek failed', source))
    frame = 0
    times, points = [], []
    try:
        while len(times) < SECONDS * FPS and cap.grab():
            if frame >= round(len(times) * fps / FPS):
                ok, image = cap.retrieve()
                if not ok:
                    raise RuntimeError((source, frame))
                scale = min(1, 480 / max(image.shape[:2]))
                image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
                h, w = image.shape[:2]
                detector.find_pose(image, draw=False)
                pose = detector.find_position(image, draw=False)
                points.append(np.array(pose)[:, 1:] if pose else np.zeros((33, 3)))
                times.append(frame / fps)
            frame += 1
    finally:
        cap.release()
        detector.close()
    if not times or (len(times) < SECONDS * FPS and abs(frame + start - total) > 1):
        raise RuntimeError((source, frame, total))
    tmp = out.with_suffix('.tmp.npz')
    np.savez_compressed(tmp, points=np.array(points, dtype='f4'), times=times, width=w, height=h)
    tmp.replace(out)
    return path.name


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    root = args.root.resolve()
    (root / 'poses8s').mkdir(exist_ok=True)
    queue = [p for p in sorted((root / 'videos').glob('subject_*.mp4'))
             if not (root / 'poses8s' / (p.stem + '.npz')).exists()]
    print(len(queue), 'pending', flush=True)
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        for i, name in enumerate(pool.map(extract, queue), 1):
            if i % 10 == 0 or i == len(queue):
                print(i, name, flush=True)
