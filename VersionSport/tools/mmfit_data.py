"""MM-Fit 2D OpenPose estimates and set-level annotations, DOI 10.1145/3432701.

Source https://mmfit.github.io/ . The S3 data archive does not carry the
explicit licenses of the separate Zenodo videos or GitHub source code.
Download only named members for local experiments. Do not redistribute.
"""
import argparse
import csv
import hashlib
import io
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import struct
import time
import zipfile
import zlib

import numpy as np
import requests


ROOT = Path(__file__).resolve().parents[2] / ".vs-motion-lab" / "mmfit"
URL = "https://s3.eu-west-2.amazonaws.com/vradu.uk/mm-fit.zip"
TOTAL = 1_742_309_258
ETAG = '"c72b4cb675f8947c448aa57622f86af3-102"'
TAIL_SHA256 = "bfa1382b65ef58fda2a10022fc5f1230f6670bb1e0e68943609452af966126b9"
FILES_SHA256 = "928b412cd5849c793d5874f8c8ed0e861d764f78d1b627eafddadf0aac02a3aa"
WORKOUTS = tuple(f"w{i:02d}" for i in range(21))
FILES = sorted(f"{w}_{suffix}" for w in WORKOUTS for suffix in ("pose_2d.npy", "labels.csv"))
# Strömbäck et al., §5.1.2, and KDMStromback/mm-fit/train_multimodal_ar.py.
SPLITS = {
    "train": "w01 w02 w03 w04 w06 w07 w08 w16 w17 w18".split(),
    "val": "w14 w15 w19".split(),
    "unseen_test": "w00 w05 w12 w13 w20".split(),
    "seen_test": "w09 w10 w11".split(),
}
EXERCISES = {
    "squats": "squat",
    "pushups": "pushup",
    "dumbbell_shoulder_press": "shoulder_press",
    "bicep_curls": "bicep_curl",
    "lunges": "lunge",
    "jumping_jacks": "jumping_jack",
}
MEDIAPIPE_TO_COCO18 = {
    0: 0, 11: 5, 12: 2, 13: 6, 14: 3, 15: 7, 16: 4,
    23: 11, 24: 8, 25: 12, 26: 9, 27: 13, 28: 10,
}


def _fetch(start, stop):
    """Request a bounded half-open byte interval. Never fall back to HTTP 200."""
    if not 0 <= start < stop <= TOTAL or stop - start > 16_000_000:
        raise ValueError((start, stop))
    interval = f"{start}-{stop - 1}"
    for attempt in range(4):
        try:
            with requests.get(URL, headers={"Range": "bytes=" + interval},
                              stream=True, timeout=(12, 50)) as r:
                r.raise_for_status()
                if (r.status_code != 206 or r.headers.get("ETag") != ETAG or
                        r.headers.get("Content-Range") != f"bytes {interval}/{TOTAL}"):
                    raise ValueError("MM-Fit archive version or HTTP range mismatch")
                data = r.content
                if len(data) != stop - start:
                    raise ValueError("incomplete range")
                return data
        except requests.RequestException:
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


def download(root):
    """Fetch missing CSV/NPY pairs. Retain any pre-existing files for verification."""
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    missing = [name for name in FILES if not (root / name).exists()]
    if not missing:
        return
    offset = TOTAL - 131072
    directory = _fetch(offset, TOTAL)
    if hashlib.sha256(directory).hexdigest() != TAIL_SHA256:
        raise ValueError("ZIP directory digest mismatch")
    with zipfile.ZipFile(io.BytesIO(directory)) as archive:
        entries = archive.infolist()
        ends = [item.header_offset for item in entries[1:]] + [archive.start_dir]
        members = {entry.filename: (entry, offset + end) for entry, end in zip(entries, ends)}

    def one(name):
        entry, end = members[f"mm-fit/{name[:3]}/{name}"]
        raw = _fetch(offset + entry.header_offset, end)
        if raw[:4] != b"PK\x03\x04" or entry.compress_type != zipfile.ZIP_DEFLATED:
            raise ValueError(name)
        start = 30 + sum(struct.unpack_from("<HH", raw, 26))
        data = zlib.decompress(raw[start:start + entry.compress_size], -15)
        if len(data) != entry.file_size or zlib.crc32(data) != entry.CRC:
            raise ValueError(f"ZIP integrity check failed for {name}")
        with (root / name).open("xb") as f:
            f.write(data)

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(one, missing))


def read_labels(root, workout):
    """Return absolute start/end frames, repetition count and unmodified label."""
    if workout not in WORKOUTS:
        raise ValueError(workout)
    with (Path(root) / f"{workout}_labels.csv").open(encoding="utf-8", newline="") as f:
        rows = [(int(a), int(b), int(n), name) for a, b, n, name in csv.reader(f)]
    if any(not (0 <= a < b and n > 0 and name) for a, b, n, name in rows):
        raise ValueError(f"invalid labels in {workout}")
    return rows


def load_workout(root, workout):
    """Return absolute frame IDs, (T,33,3) pixel landmarks and raw set labels.

    Visibility in this adapter is a binary presence mask, not model confidence.
    Index by frame IDs (e.g. searchsorted), not row offsets. Gaps are retained.
    """
    labels = read_labels(root, workout)
    data = np.load(Path(root) / f"{workout}_pose_2d.npy", allow_pickle=False, mmap_mode="r")
    if data.ndim != 3 or data.shape[0] != 2 or data.shape[2] != 19:
        raise ValueError(data.shape)
    frames = data[0, :, 0].astype(np.int64)
    if not (np.all(data[:, :, 0] == frames) and np.all(np.diff(frames) > 0)):
        raise ValueError(f"invalid frame IDs in {workout}")
    points = np.zeros((len(frames), 33, 3), dtype=np.float32)
    for target, source in MEDIAPIPE_TO_COCO18.items():
        xy = data[:, :, source + 1].T
        present = np.isfinite(xy).all(axis=1) & (xy > 0).all(axis=1)
        points[present, target, :2] = xy[present]
        points[present, target, 2] = 1.0
    return frames, points, labels


def verify(root):
    digest = hashlib.sha256()
    for name in FILES:
        digest.update(hashlib.sha256((Path(root) / name).read_bytes()).digest())
    if digest.hexdigest() != FILES_SHA256:
        raise ValueError("MM-Fit 42-file digest mismatch")
    print("SHA256", digest.hexdigest())
    for split, workouts in SPLITS.items():
        rows = []
        for w in workouts:
            frames, points, labels = load_workout(root, w)
            if not len(frames) or not np.isfinite(points).all():
                raise ValueError(w)
            rows.extend(labels)
        counts = [n for _, _, n, name in rows if name in EXERCISES]
        print(split, "all sets/reps", len(rows), sum(r[2] for r in rows),
              "supported sets/reps", len(counts), sum(counts))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    if args.download:
        download(args.root)
    verify(args.root)
