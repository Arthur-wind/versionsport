"""下载并读取 UI-PRMD 的 Vicon 深蹲、直线弓步分段数据（PDDL v1.0）。

https://www.idahofallshighered.org/vakanski/ui-prmd.html
https://doi.org/10.3390/data3010002 （表 2 为标记点顺序）
"""
import argparse
from collections import Counter
import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import numpy as np


# 官方链接与此次下载的 SHA-256，按文件名和哈希锁定数据版本。
ARCHIVES = (
    ("Segmented Movements.zip", True,
     "https://1drv.ms/u/c/2600ce6ff81ee427/IQC9eKnEtNuXSa7xBkqyQ4F8Af7UWPXERZQuiBzuXYKbkLs?e=5L0syk&download=1",
     "37478419e5bd6cdb814a94d1ec0fa0b2dfa6497cae03d25e1c2fbc51c676d721"),
    ("Incorrect Segmented Movements.zip", False,
     "https://1drv.ms/u/c/2600ce6ff81ee427/IQDrDiTy9kFQSpNint0GXr8AAe0ehfx9slOVh4kG6PPuWHE?e=gN0pP4&download=1",
     "d886f76e5096e934f7200a9307a2ad29327ab396a3728439f8e9bcd4717ac154"),
)


def _check(path, expected):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != expected:
        raise ValueError(f"SHA-256 mismatch: {path}")


def download(root):
    """只下载缺少的压缩包，完整校验后再存入数据目录。"""
    import requests

    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    for filename, _, url, digest in ARCHIVES:
        destination = root / filename
        if destination.exists():
            _check(destination, digest)
            continue
        with TemporaryDirectory(dir=root) as directory:
            temp = Path(directory) / filename
            with requests.get(url, stream=True, timeout=60) as remote, temp.open("xb") as stream:
                remote.raise_for_status()
                for chunk in remote.iter_content(1024 * 1024):
                    stream.write(chunk)
            _check(temp, digest)
            temp.rename(destination)


def _landmarks(stream):
    """39 个 Vicon 标记转为 MediaPipe 编号的子集，髋点取同侧 ASIS 和 PSIS 中点。"""
    raw = np.loadtxt(stream, delimiter=",", ndmin=2)
    if raw.shape[1] != 39 * 3:
        raise ValueError(f"unexpected Vicon shape: {raw.shape}")
    raw = raw.reshape(-1, 39, 3)
    raw[(raw == 0).all(axis=-1) | ~np.isfinite(raw).all(axis=-1)] = np.nan
    xyz = np.full((len(raw), 33, 3), np.nan)
    xyz[:, 11:15] = raw[:, [9, 16, 11, 18]]  # 肩、肘
    xyz[:, 15:17] = (raw[:, [13, 20]] + raw[:, [14, 21]]) / 2  # 腕
    xyz[:, 23:25] = (raw[:, 23:25] + raw[:, 25:27]) / 2  # 髋部近似
    xyz[:, 25:33] = raw[:, [28, 34, 30, 36, 31, 37, 32, 38]]  # 膝、踝、跟、趾
    return xyz


def episodes(root):
    """依次返回动作、参与者号、重复号、正确示范标记、[帧,33,3] 绝对坐标（mm，100 Hz）。"""
    for filename, correct, _, digest in ARCHIVES:
        path = Path(root) / filename
        _check(path, digest)
        suffix = "" if correct else "_inc"
        with ZipFile(path) as archive:
            for movement, exercise in ((1, "squat"), (3, "lunge")):
                for subject in range(1, 11):
                    if movement == 3 and subject == 3:  # 官网列明该人缺失 Vicon 弓步数据
                        continue
                    for episode in range(1, 11):
                        name = f"m{movement:02d}_s{subject:02d}_e{episode:02d}_positions{suffix}.txt"
                        with archive.open(f"{path.stem}/Vicon/Positions/{name}") as stream:
                            xyz = _landmarks(stream)
                        yield exercise, subject, episode, correct, xyz


def project(xyz, yaw=90, fps=10):
    """正交投影到 512×512，正面 0°，侧面 90°。每行 [id,x,y,标记可用性]。"""
    if not 0 < fps <= 100 or not np.isfinite(yaw):
        raise ValueError("expected 0 < fps <= 100 and finite yaw")
    # 每段用同一个水平轴和比例尺，保留身体移动和旋转。
    side = np.nanmedian(xyz[:, 11, :2] - xyz[:, 12, :2], axis=0)
    length = np.linalg.norm(side)
    if not np.isfinite(length) or length == 0:
        raise ValueError("missing shoulder axis")
    side /= length
    angle = np.radians(yaw)
    axis = np.cos(angle) * side + np.sin(angle) * np.array([side[1], -side[0]])
    xy = np.stack((xyz[:, :, :2] @ axis, -xyz[:, :, 2]), axis=-1)
    lo, hi = np.nanmin(xy, axis=(0, 1)), np.nanmax(xy, axis=(0, 1))
    indices = np.rint(np.arange(0, len(xyz), 100 / fps)).astype(int)
    xy = xy[indices[indices < len(xyz)]]
    xy = (xy - (lo + hi) / 2) * (448 / (hi - lo).max()) + 256
    visible = np.isfinite(xy).all(axis=-1)
    points = np.zeros((len(xy), 33, 4))
    points[:, :, 0] = np.arange(33)
    points[:, :, 1:3] = np.where(visible[..., None], xy, 0)
    points[:, :, 3] = visible
    return points


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    if args.download:
        download(args.directory)
    counts, frames = Counter(), Counter()
    for action, _, _, correct, xyz in episodes(args.directory):
        counts[action, correct] += 1
        frames[action, correct] += len(xyz)
    for key, n in counts.items():
        print(key[0], "correct" if key[1] else "incorrect", n, "segments,", frames[key], "frames")
