"""对公开真人平板片段跑相同三入口。原片保留在独立临时目录，不能据片长推算人工有效秒数。"""
import argparse
import asyncio
import csv
import hashlib
from pathlib import Path
import tempfile

from entry_video import init, trial


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--video", type=Path, required=True)
    parser.add_argument("--version", choices=("before", "after"), required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.app = args.app.resolve()
    args.first_i420 = None
    data = args.video.read_bytes()
    if hashlib.sha256(data).hexdigest() != "987d382866e5d9140ef9a025c764d4a966cb147da3f7b1c7f08ccb36c7f6c0eb":
        raise ValueError("平板片段版本变更，须重新核对")
    init(args.app)
    with tempfile.TemporaryDirectory() as temp:
        original = Path(temp) / "clip_000181.mp4"
        original.write_bytes(data)
        results = asyncio.run(trial(args, {"exercise": "plank"}, original))
    for r in results:
        r.update(version=args.version, id="sport-000181", reference="未验证")
    keys = list(dict.fromkeys(k for row in results for k in row))
    with args.out.open("x", newline="", encoding="utf-8") as fp:
        writer = csv.DictWriter(fp, keys, lineterminator="\n")
        writer.writeheader()
        writer.writerows(results)
    print(results)


if __name__ == "__main__":
    main()
