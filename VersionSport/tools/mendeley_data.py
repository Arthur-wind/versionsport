"""Selective range download for DOI 10.17632/kgbb3yn47p.3, CC BY 4.0.

Duddela Sai Prashanth, Priya Kamath, Rakshith Bhandary, S Ashlesh Pai,
Pratham PN, Advith P, Abhishek Mashetty (2026), Mendeley Data, V3.
A Multi-View Raw Video Dataset of Seven Fitness Exercises with Good/Bad Form Labels.
https://data.mendeley.com/datasets/kgbb3yn47p/3
https://creativecommons.org/licenses/by/4.0/

No full archive is saved. Only one organization is used, with filenames
normalized from directory labels. No pickle or other executable input.

Use manifest_clean.csv for model development. It excludes *all* copies of
files duplicated anywhere in the seven-class archive, including other
classes not requested. The source labels cannot resolve these conflicts.
"""
import argparse
from collections import Counter
import csv
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import io
import os
from pathlib import Path
import re
import struct
import threading
import time
import zipfile
import zlib

import requests

UUID = '2499db21-0988-42a4-b068-0e79a8a3c51a'
URL = f'https://data.mendeley.com/public-files/datasets/kgbb3yn47p/files/{UUID}/file_downloaded'
TOTAL = 3113469788
TAIL_SIZE = 262144
TAIL_SHA256 = '298694db1c504e3bb4a06b416bb7b80942da90bfc2013e2ff142f05adda9e9e0'
MANIFEST_SHA256 = 'd3a48fa0203471fe63e31254a91359d7b14041095135aee0794a37770984a47d'
EXERCISES = ('squat', 'push_up', 'shoulder', 'bicep_curl')
LOCAL = threading.local()


def fetch(start, end):
    """Half-open interval, no fallback to a multi-GB HTTP 200."""
    if not hasattr(LOCAL, 'session'):
        LOCAL.session = requests.Session()
        LOCAL.url = URL
    expected = f'bytes {start}-{end-1}/{TOTAL}'
    for i in range(5):
        try:
            with LOCAL.session.get(LOCAL.url, headers={'Range': f'bytes={start}-{end-1}'},
                                   stream=True, timeout=(12, 35)) as r:
                if r.status_code != 206 or r.headers.get('Content-Range') != expected:
                    raise ValueError(f'unexpected response for {expected}: HTTP {r.status_code}')
                body = r.content
                if len(body) != end - start:
                    raise ValueError('short range response')
                LOCAL.url = r.url
                return body
        except (requests.RequestException, ValueError):
            LOCAL.url = URL
            if i == 4:
                raise
            time.sleep(2 ** i)


def catalog():
    data = fetch(TOTAL - TAIL_SIZE, TOTAL)
    if hashlib.sha256(data).hexdigest() != TAIL_SHA256:
        raise ValueError('the archive tail differs from the audited V3 release')
    with zipfile.ZipFile(io.BytesIO(data)) as view:
        infos = view.infolist()
    # The V3 audit also read the matching files outside our four classes.
    # All 33 groups sharing size and CRC32 in this pinned central directory
    # were independently verified to have identical SHA-256 hashes.
    counts = Counter((e.file_size, e.CRC) for e in infos if e.filename.endswith('.mp4'))
    if Counter(counts.values()) != {1: 975, 2: 32, 3: 1}:
        raise ValueError('unexpected duplicate groups')
    excluded = {key for key, n in counts.items() if n > 1}
    selected = []
    for e, nxt in zip(infos, infos[1:]):
        if not e.filename.endswith('.mp4'):
            continue
        _, exercise, quality, angle, raw_name = e.filename.split('/')
        if exercise not in EXERCISES:
            continue
        m = re.fullmatch(r'subject_(\d{3})_(.+)_(good|bad)_(side|front|diagonal)\.mp4', raw_name)
        if not m or (m[3], m[4]) != (quality, angle):
            raise ValueError(e.filename)
        filename = f'subject_{m[1]}_{exercise}_{quality}_{angle}.mp4'
        if raw_name != filename and raw_name != 'subject_003_bicep_good_side.mp4':
            raise ValueError(e.filename)
        if e.compress_type != zipfile.ZIP_DEFLATED or not 0 < e.file_size <= 40_000_000:
            raise ValueError(e.filename)
        selected.append((exercise, filename, e, e.header_offset + TOTAL - TAIL_SIZE,
                         nxt.header_offset + TOTAL - TAIL_SIZE))
    if len(set(e[1] for e in selected)) != 594 or len(selected) != 594:
        raise ValueError('unexpected archive layout')
    return sorted(selected, key=lambda x: (EXERCISES.index(x[0]), x[3])), excluded


def check(data, entry):
    return len(data) == entry.file_size and zlib.crc32(data) == entry.CRC and data[4:8] == b'ftyp'


def chunks(root, rows):
    part = []
    for row in rows:
        exercise, filename, e, start, end = row
        path = root / filename
        if path.is_file():
            if not check(path.read_bytes(), e):
                raise ValueError(f'existing file checksum mismatch: {path}')
            continue
        if part and (start != part[-1][4] or end - part[0][3] > 15_000_000):
            yield part
            part = []
        part.append(row)
    if part:
        yield part


def save(root, part):
    base, limit = part[0][3], part[-1][4]
    raw = fetch(base, limit)
    for exercise, filename, e, start, end in part:
        offset = start - base
        if raw[offset:offset+4] != b'PK\x03\x04':
            raise ValueError(filename)
        n, extra = struct.unpack_from('<HH', raw, offset+26)
        if raw[offset+30:offset+30+n] != e.filename.encode():
            raise ValueError(filename)
        begin = offset + 30 + n + extra
        d = zlib.decompressobj(-15)
        body = d.decompress(raw[begin:begin+e.compress_size], e.file_size + 1)
        if not d.eof or not check(body, e):
            raise ValueError(f'CRC, size or MP4 signature mismatch: {filename}')
        target = root / filename
        tmp = root / (filename + f'.{os.getpid()}.part')
        tmp.write_bytes(body)
        tmp.replace(target)
    return len(raw)


def write_manifest(path, entries, expected=None):
    tmp = path.with_suffix(f'.{os.getpid()}.csv.part')
    with tmp.open('w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['filename', 'archive_member', 'size', 'crc32', 'sha256'])
        w.writerows(entries)
    if expected is not None and hashlib.sha256(tmp.read_bytes()).hexdigest() != expected:
        tmp.unlink()
        raise ValueError('manifest differs from the audited V3 clips')
    tmp.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--workers', type=int, default=5, choices=range(1, 11))
    parser.add_argument('--exercises', nargs='+', choices=EXERCISES, default=EXERCISES)
    args = parser.parse_args()
    root = args.directory / 'videos'
    root.mkdir(exist_ok=True, parents=True)
    selected, excluded = catalog()
    rows = [row for row in selected if row[0] in args.exercises]
    parts = list(chunks(root, rows))
    print(f'{len(rows)} clips, {len(parts)} ranges to fetch', flush=True)
    t = time.monotonic()
    files = size = failed = 0
    with ThreadPoolExecutor(args.workers) as pool:
        work = {pool.submit(save, root, part): part for part in parts}
        for fut in as_completed(work):
            part = work[fut]
            try:
                size += fut.result()
                files += len(part)
                elapsed = time.monotonic() - t
                print(f'{files} files, {size/1e6:.1f} MB, {size/elapsed/1e6:.2f} MB/s, {part[0][1]}', flush=True)
            except (ValueError, zlib.error, requests.RequestException) as error:
                failed += 1
                print(f'{part[0][1]}: {type(error).__name__}, rerun to retry', flush=True)
    if failed:
        raise SystemExit(f'{failed} ranges failed')
    suffix = '' if set(args.exercises) == set(EXERCISES) else '-' + '-'.join(sorted(set(args.exercises)))
    entries = []
    for _, filename, e, _, _ in rows:
        data = (root / filename).read_bytes()
        if not check(data, e):
            raise ValueError(filename)
        entries.append((filename, e.filename, e.file_size, f'{e.CRC:08x}', hashlib.sha256(data).hexdigest()))
    counts = Counter(x[-1] for x in entries)
    # Duplicate groups include conflicting quality labels and participant codes.
    # Exclude all copies instead of arbitrarily picking a representative.
    unique = [x for x in entries if counts[x[-1]] == 1]
    duplicates = sorted((x for x in entries if counts[x[-1]] > 1), key=lambda x: x[-1])
    clean = [x for x in entries if (x[2], int(x[3], 16)) not in excluded]
    rejected = [x for x in entries if (x[2], int(x[3], 16)) in excluded]
    write_manifest(args.directory / ('manifest' + suffix + '.csv'), entries,
                   None if suffix else MANIFEST_SHA256)
    for name, data in [('manifest_unique', unique), ('duplicates', duplicates),
                       ('manifest_clean', clean), ('excluded', rejected)]:
        write_manifest(args.directory / (name + suffix + '.csv'), data)
    print(f'{len(entries)} verified, {len(unique)} unique within selection, '
          f'{len(rejected)} excluded after checking all 7 classes, {len(clean)} retained')


if __name__ == '__main__':
    main()
