"""Re-extract MM-Fit jumping jacks or curls with the application's PoseDetector.

Zenodo record 7672767, Strömbäck et al., CC BY 4.0, https://zenodo.org/records/7672767
https://creativecommons.org/licenses/by/4.0/
Only read MP4 headers, keyframes and video ranges needed for labeled sets.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import ExitStack
import json
from pathlib import Path
import shutil
import sys
import time

import cv2
import numpy as np
import requests

from mmfit_data import ROOT, SPLITS, load_workout, read_labels

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from vision_core import PoseDetector
sys.path.insert(0, str(ROOT.parent / "deps"))
import av


OUTPUT = ROOT.parent / "mmfit_rgb"
CURL_OUTPUT = ROOT.parent / "mmfit_curl"
GROUPS = ("train", "val", "unseen_test")
PAD = 18  # 0.6 seconds at the confirmed 30 Hz
STEP = 3


class VideoRanges:
    """Seekable, read-only MP4 with a local range cache. Positions are in bytes."""

    def __init__(self, workout, directory, session):
        self.workout = workout
        self.directory = directory
        self.session = session
        self.url = f"https://zenodo.org/api/records/7672767/files/{workout}_rgb.mp4/content"
        self.pos = 0
        self.size = None
        self.parts = {}
        self.fetch(0, 131072)
        header = self.parts[0]
        index = header.find(b"mdat")
        if index < 4 or header[4:8] != b"ftyp":
            raise ValueError(f"{workout} MP4 layout")
        self.media_end = index - 4 + int.from_bytes(header[index - 4:index], "big")
        self.fetch(self.media_end, self.size)
        if self.parts[self.media_end][4:8] != b"moov":
            raise ValueError(f"{workout} missing moov")
        # Clock correction may move the next seek a little earlier. Reuse
        # already fetched pilot ranges even when their start offsets differ.
        for path in directory.glob(f"{workout}_*_{self.size}.part"):
            _, start, stop, _ = path.stem.split("_")
            a, b = int(start), int(stop)
            if a not in self.parts and path.stat().st_size == b - a:
                self.fetch(a, b)

    def fetch(self, start, stop):
        length = stop - start
        if not 0 < length <= 8 * 1024**2 or sum(map(len, self.parts.values())) > 100_000_000:
            raise ValueError(f"unexpectedly large range for {self.workout}")
        name = f"{self.workout}_{start}_{stop}_"
        caches = [self.directory]
        if self.directory == CURL_OUTPUT / "ranges":
            caches.append(OUTPUT / "ranges")
        for cache in caches:
            for path in cache.glob(name + "*.part"):
                size = int(path.stem.split("_")[-1])
                if self.size in (None, size) and path.stat().st_size == length:
                    self.size = size
                    self.parts[start] = path.read_bytes()
                    return
        interval = f"{start}-{stop - 1}"
        for attempt in range(5):
            try:
                with self.session.get(self.url, headers={"Range": "bytes=" + interval},
                                      stream=True, timeout=(15, 60)) as response:
                    if response.status_code == 429 and attempt < 4:
                        time.sleep(int(response.headers.get("Retry-After", 60)))
                        continue
                    response.raise_for_status()
                    bounds = response.headers.get("Content-Range", "")
                    size = int(bounds.rsplit("/", 1)[-1])
                    if (response.status_code != 206 or bounds != f"bytes {interval}/{size}"
                            or self.size not in (None, size)):
                        raise ValueError(f"{self.workout} invalid range {bounds}")
                    data = response.content
                    if len(data) != length:
                        raise ValueError("truncated range")
                    break
            except requests.RequestException:
                if attempt == 4:
                    raise
                time.sleep(2 ** attempt)
        self.size = size
        self.parts[start] = data
        path = self.directory / f"{name}{size}.part"
        temp = path.with_suffix(".tmp")
        temp.write_bytes(data)
        temp.replace(path)

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = (0, self.pos, self.size)[whence] + offset
        return self.pos

    def read(self, count):
        start = self.pos
        if start >= self.size:
            return b""
        for offset, part in self.parts.items():
            if offset <= start < offset + len(part):
                break
        else:
            offset = start
            following = min(pos for pos in self.parts if pos > start)
            self.fetch(start, min(start + 4 * 1024**2, following))
            part = self.parts[offset]
        data = part[start - offset:start - offset + count]
        self.pos += len(data)
        return data


def extract(container, stream, dest, label, lag=0):
    start, end, count, _ = label
    first, last = start - PAD - lag, end + PAD - lag
    if first < 0 or last >= stream.frames:
        raise ValueError(f"{dest} outside video")
    container.seek(int(first / (30 * stream.time_base)), stream=stream, backward=True)
    context = stream.codec_context
    scale = 480 / max(context.width, context.height)
    width, height = round(context.width * scale), round(context.height * scale)
    frames = np.arange(first, last + 1, STEP)
    points = np.zeros((len(frames), 33, 3), np.float32)
    detector = PoseDetector()
    i = 0
    try:
        for frame in container.decode(stream):
            index = round(frame.pts * frame.time_base * 30)
            if index < frames[i]:
                continue
            if index != frames[i]:
                raise ValueError(f"{dest} missing frame {frames[i]}")
            image = cv2.resize(frame.to_ndarray(format="bgr24"), (width, height),
                               interpolation=cv2.INTER_AREA)
            detector.find_pose(image, draw=False)
            result = detector.find_position(image, draw=False)
            if result:
                points[i] = np.asarray(result, np.float32)[:, 1:4]
            i += 1
            if i == len(frames):
                break
    finally:
        detector.close()
    if i != len(frames) or not np.isfinite(points).all():
        raise ValueError(f"incomplete sequence {dest}")
    temp = dest.with_suffix(".tmp")
    with temp.open("wb") as f:
        np.savez_compressed(f, points=points, times=(frames - first) / 30.0,
                            width=width, height=height, count=count)
    temp.replace(dest)
    print(dest.name, len(points), "frames,", np.any(points[:, :, 2], axis=1).sum(),
          "detections,", count, "reps", flush=True)


def arm_signal(points, exercise):
    """Signed vertical shoulder-to-wrist distance in pixels, both sides."""
    y = points[:, :, 1].astype(np.float64)
    if exercise == "bicep_curls":
        # Opposing arm movements can cancel in a sum. Keep both signed signals.
        return y[:, [11, 12]] - y[:, [15, 16]]
    return (y[:, 11] + y[:, 12] - y[:, 15] - y[:, 16])[:, None]


def alignment(root, workout, pilot, exercise="jumping_jacks"):
    """Fit one clock per recording using all pilot clips, without repetition counts.

    Positive lag means OpenPose frame IDs run ahead of RGB presentation times.
    Keep the native 30 Hz grid within each short clip. Only shift its origin.
    """
    frames, points, _ = load_workout(root, workout)
    reference = arm_signal(points, exercise)
    offsets = np.arange(-300, 301)
    centers, peaks, scores, zero = [], [], [], []
    for path, (start, end) in pilot:
        with np.load(path, allow_pickle=False) as cache:
            signal = arm_signal(cache["points"], exercise)
        sample = start - PAD + STEP * np.arange(len(signal))
        target = sample[None, :] + offsets[:, None]
        indices = np.searchsorted(frames, target).clip(0, len(frames) - 1)
        known = frames[indices] == target
        # Compare the same moving body in two estimate streams. Missing OpenPose
        # frames must not turn into copies of the next observation.
        known = known[:, :, None]
        size = known.sum(axis=1, keepdims=True).clip(1)
        x = reference[indices]
        x = (x - (x * known).sum(axis=1, keepdims=True) / size) * known
        y = (signal - (signal * known).sum(axis=1, keepdims=True) / size) * known
        denom = np.linalg.norm(x, axis=(1, 2)) * np.linalg.norm(y, axis=(1, 2))
        corr = (x * y).sum(axis=(1, 2)) / np.maximum(denom, 1e-9)
        corr[size[:, 0, 0] < 0.9 * len(signal)] = -1
        best = np.argmax(corr)
        centers.append((start + end) / 2)
        peaks.append(int(offsets[best]))
        scores.append(float(corr[best]))
        zero.append(float(corr[len(offsets) // 2]))
    # A stationary clock needs no adjustment. Require strong correlation and
    # consistency across all clips before interpreting a peak as clock drift.
    slope = intercept = 0.0
    if max(map(abs, peaks)) > 5:
        if len(peaks) < 3:
            raise ValueError(f"not enough clips to correct {workout} clock")
        slope, intercept = np.polyfit(centers, peaks, deg=1)
        residual = np.asarray(peaks) - np.polyval([slope, intercept], centers)
        if (min(scores) < .80 or abs(slope) > .005 or
                max(abs(residual)) > 4 or np.mean(scores) - np.mean(zero) < .10):
            raise ValueError(f"uncertain clock for {workout} {peaks} {scores} {zero}")
    shifts = np.rint(np.polyval([slope, intercept], centers)).astype(int).tolist()
    return dict(center_frames=centers, peak_lag_frames=peaks, peak_corr=scores,
                zero_corr=zero, slope=float(slope), intercept=float(intercept),
                subtract_frames=shifts)


def process(workout, root, output, exercise="jumping_jacks"):
    labels = [row for row in read_labels(root, workout) if row[3] == exercise]
    todo = [(output / f"{workout}_{i}.npz", row) for i, row in enumerate(labels)]
    if not todo:
        return np.zeros(4, dtype=np.int64)
    with ExitStack() as stack:
        container = None

        def capture(path, label, shift=0):
            nonlocal container
            if container is None:
                session = stack.enter_context(requests.Session())
                source = VideoRanges(workout, output / "ranges", session)
                container = stack.enter_context(av.open(source, mode="r", format="mp4"))
                stream = container.streams.video[0]
                stream.codec_context.thread_count = 1
                print(workout, stream.average_rate, "fps,", stream.frames, "frames", flush=True)
                if stream.average_rate != 30 or stream.start_time != 0:
                    raise ValueError(f"{workout} unexpected frame rate or origin")
            extract(container, container.streams.video[0], path, label, shift)

        pilot = []
        for path, label in todo:
            initial = output / "pilot" / path.name
            if not initial.exists():
                capture(initial, label)
            pilot.append((initial, label[:2]))
        fit = alignment(root, workout, pilot, exercise)
        sync = output / "pilot" / f"{workout}.json"
        if sync.exists():
            old = json.loads(sync.read_text(encoding="utf-8"))
            if old["subtract_frames"] != fit["subtract_frames"]:
                raise ValueError(f"clock changed for {workout}, use a new output directory")
        elif any(path.exists() for path, _ in todo):
            raise ValueError(f"unverified existing results for {workout}, use a new output directory")
        else:
            sync.write_text(json.dumps(fit, indent=2) + "\n", encoding="utf-8")
        print(workout, "subtract frames", fit["subtract_frames"], flush=True)
        for (path, label), (initial, _), shift in zip(todo, pilot, fit["subtract_frames"]):
            if path.exists():
                continue
            if shift:
                capture(path, label, shift)
            else:
                shutil.copyfile(initial, path)
    totals = np.zeros(4, dtype=np.int64)
    for path, (start, end, count, _) in todo:
        length = (end - start + 2 * PAD) // STEP + 1
        with np.load(path, allow_pickle=False) as cache:
            points = cache["points"]
            if (points.shape != (length, 33, 3) or not np.isfinite(points).all()
                    or not np.all((points[:, :, 2] >= 0) & (points[:, :, 2] <= 1))
                    or not np.array_equal(cache["times"], np.arange(length) * STEP / 30)
                    or max(int(cache["width"]), int(cache["height"])) != 480
                    or int(cache["count"]) != count):
                raise ValueError(f"invalid pose cache {path}")
            totals += [1, count, length, np.any(points[:, :, 2], axis=1).sum()]
    return totals


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--exercise", choices=("jumping_jacks", "bicep_curls"), default="jumping_jacks")
    parser.add_argument("--split", nargs="+", choices=GROUPS, default=GROUPS)
    args = parser.parse_args()
    curls = args.exercise == "bicep_curls"
    if args.output is None:
        args.output = CURL_OUTPUT if curls else OUTPUT
    elif args.output.resolve() == (OUTPUT if curls else CURL_OUTPUT):
        parser.error("use a separate output directory for each exercise")
    (args.output / "ranges").mkdir(parents=True, exist_ok=True)
    (args.output / "pilot").mkdir(parents=True, exist_ok=True)
    cv2.setNumThreads(1)
    failures = []
    with ThreadPoolExecutor(max_workers=3 if curls else 2) as pool:
        for split in args.split:
            workouts = SPLITS[split][::-1] if curls else SPLITS[split]
            futures = {pool.submit(process, w, args.root, args.output, args.exercise): w for w in workouts}
            totals = np.zeros(4, dtype=np.int64)
            for future in as_completed(futures):
                if future.exception():
                    print(futures[future], repr(future.exception()), flush=True)
                    failures.append(futures[future])
                else:
                    totals += future.result()
            print(split, "sets/reps/frames/detections", *totals, flush=True)
    if failures:
        raise RuntimeError(f"retry missing workouts {failures}")


if __name__ == "__main__":
    main()
