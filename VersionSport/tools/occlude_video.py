"""Deterministic partial occlusion stress test using cached MM-Fit RGB frames.

David Strömbäck, Sangxia Huang, Valentin Radu, https://doi.org/10.5281/zenodo.7672767
CC BY 4.0 https://creativecommons.org/licenses/by/4.0/ . Re-sampled, downscaled and
masked in memory. No modified images are saved. No counter is called here.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np

from mmfit_data import EXERCISES, ROOT, SPLITS, read_labels
from mmfit_rgb import PAD, STEP, PoseDetector, VideoRanges, av

LAB = ROOT.parent
OUTPUT = LAB / 'motion-v2' / 'occluded'
DIRECTORIES = dict(jumping_jack='mmfit_rgb', bicep_curl='mmfit_curl')
POLICY = 'side-v1'
# 10 Hz. First event at t=1.0s, then every 2.0s. Left first, then right.
BEGIN, PERIOD, LENGTH = 10, 20, 3
THRESHOLD = .65


def box_for(row, exercise, width, height, side):
    if not row.any():
        return None
    margin = round(max(width, height) * .03)
    joint = 25 if exercise == 'squat' else 13
    targets = [joint + side, joint + 2 + side]
    points = row[targets, :2]
    left, top = np.floor(points.min(axis=0)).astype(int) - margin
    right, bottom = np.floor(points.max(axis=0)).astype(int) + margin + 1
    x0, y0 = max(0, int(left)), max(0, int(top))
    x1, y1 = min(width, int(right)), min(height, int(bottom))
    if x1 > x0 and y1 > y0:
        return x0, y0, x1, y1, targets
    return None


def rectangles(xyz, exercise, width, height):
    for i in range(BEGIN, len(xyz), PERIOD):
        side = (i // PERIOD) % 2
        for t in range(i, min(i + LENGTH, len(xyz))):
            box = box_for(xyz[t], exercise, width, height, side)
            if box:
                yield t, box


def infer(container, first, boxes, shape, name):
    width, height, length = shape
    stream = container.streams.video[0]
    if stream.average_rate != 30 or stream.start_time != 0:
        raise ValueError(f'Unexpected time base: {name}')
    container.seek(int(first / (30 * stream.time_base)), stream=stream, backward=True)
    points = np.zeros((length, 33, 3), np.float32)
    detector = PoseDetector()
    i = 0
    try:
        for frame in container.decode(stream):
            target = first + i * STEP
            index = round(frame.pts * frame.time_base * 30)
            if index < target:
                continue
            if index != target:
                raise ValueError(f'{name} missing RGB frame {target}')
            image = cv2.resize(frame.to_ndarray(format='bgr24'), (width, height),
                               interpolation=cv2.INTER_AREA)
            if i in boxes:
                x0, y0, x1, y1, _ = boxes[i]
                image[y0:y1, x0:x1] = 24
            detector.find_pose(image, draw=False)
            row = detector.find_position(image, draw=False)
            if row:
                points[i] = np.asarray(row, np.float32)[:, 1:4]
            i += 1
            if i == length:
                break
    finally:
        detector.close()
    if i != length:
        raise ValueError(f'{name} incomplete sequence')
    return points


class Offline:
    def get(self, *args, **kwargs):
        raise FileNotFoundError('Cannot find cached video bytes. First run the clean extraction.')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def quality(before, after, boxes, w, h):
    # Inspect the target joint pair only, including partially off-frame cases.
    report = dict(frames=len(before), planned=sum(BEGIN <= i % PERIOD < BEGIN + LENGTH
                                                 for i in range(len(before))),
                  masked=len(boxes), area=0, clear_pairs=0, masked_pairs=0,
                  visibility_loss=0, visibility_gain=0, fully_in_frame=0)
    for i, (x0, y0, x1, y1, joints) in boxes.items():
        clean = before[i, joints]
        report['area'] += (x1 - x0) * (y1 - y0) / (w * h)
        report['fully_in_frame'] += int(((clean[:, :2] >= 0) & (clean[:, :2] < [w, h])).all())
        visible = bool((clean[:, 2] >= THRESHOLD).all())
        disturbed = bool((after[i, joints, 2] >= THRESHOLD).all())
        report['clear_pairs'] += int(visible)
        report['masked_pairs'] += int(disturbed)
        report['visibility_loss'] += int(visible and not disturbed)
        report['visibility_gain'] += int(disturbed and not visible)
    return report


def process(job):
    exercise, workout, dest = job
    root = LAB / DIRECTORIES[exercise]
    labels = [r for r in read_labels(ROOT, workout) if EXERCISES.get(r[3]) == exercise]
    if not labels:
        return
    shifts = json.loads((root / 'pilot' / (workout + '.json')).read_text('utf-8'))['subtract_frames']
    if len(shifts) != len(labels):
        raise ValueError('Unexpected alignment parameters')
    source = VideoRanges(workout, root / 'ranges', Offline())
    with av.open(source, mode='r', format='mp4') as container:
        container.streams.video[0].codec_context.thread_count = 1
        for j, (start, end, count, _) in enumerate(labels):
            key = f'{workout}_{j}'
            path = root / (key + '.npz')
            output = dest / path.name
            meta = output.with_suffix('.json')
            with np.load(path, allow_pickle=False) as data:
                before = data['points']
                width, height = int(data['width']), int(data['height'])
                times = data['times']
                first = start - PAD - shifts[j]
                if (int(data['count']) != count or len(before) != (end - start + 2 * PAD)//STEP + 1
                        or not np.array_equal(times, np.arange(len(before))*STEP / 30)
                        or max(width, height) != 480):
                    raise ValueError(f'{path} incompatible clean cache')
            boxes = dict(rectangles(before, exercise, width, height))
            config = dict(policy=POLICY, exercise=exercise, start_frame=first,
                          clean_sha256=sha(path), boxes={str(k): list(v) for k, v in boxes.items()})
            if output.is_file() or meta.is_file():
                prior = json.loads(meta.read_text('utf-8'))
                if prior['config'] != config or prior['sha256'] != sha(output):
                    raise ValueError(f'{output} incompatible. Use a new output directory.')
                continue
            after = infer(container, first, boxes, (width, height, len(before)), key)
            if (not np.isfinite(after).all() or not np.all((after[:, :, 2] >= 0) & (after[:, :, 2] <= 1))
                    or not np.allclose(after[:BEGIN], before[:BEGIN], atol=.001, rtol=0)):
                raise ValueError(f'{key} clean prefix or validity check failed')
            report = quality(before, after, boxes, width, height)
            temp = output.with_suffix('.partial')
            with temp.open('wb') as out:
                np.savez_compressed(out, points=after, count=count, times=times,
                                    width=width, height=height)
            manifest = dict(config=config, stats=report, sha256=sha(temp))
            meta.write_text(json.dumps(manifest, separators=(',', ':')) + '\n', encoding='utf-8')
            temp.replace(output)
            print(exercise, key, report['frames'], 'frames,', report['masked'], 'masked', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=OUTPUT)
    parser.add_argument('--exercise', nargs='+', choices=list(DIRECTORIES), default=['jumping_jack', 'bicep_curl'])
    parser.add_argument('--workout', nargs='+', choices=SPLITS['unseen_test'], default=SPLITS['unseen_test'])
    parser.add_argument('--workers', type=int, choices=(1, 2), default=2)
    args = parser.parse_args()
    jobs = []
    for exercise in dict.fromkeys(args.exercise):
        dest = args.output / exercise
        dest.mkdir(parents=True, exist_ok=True)
        jobs.extend((exercise, w, dest) for w in dict.fromkeys(args.workout))
    cv2.setNumThreads(1)
    with ThreadPoolExecutor(max_workers=args.workers) as workers:
        list(workers.map(process, jobs))


if __name__ == '__main__':
    main()
