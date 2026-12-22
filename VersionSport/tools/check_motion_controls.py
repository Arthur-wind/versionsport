"""在独立进程用同一受测目录的引擎回放 MM-Fit 未见参与者及错选动作。"""
import argparse
import csv
from pathlib import Path
from unittest.mock import patch

import numpy as np

import strength_benchmark as source
from file_analyzer import FileAnalyzer
from motion_session import MotionSession
from vision_core import PoseDetector


def controls(lab):
    with (patch.object(source, "LAB", lab), patch.object(source, "ROOT", lab / "motion-v2"),
          patch.object(PoseDetector, "__init__", return_value=None),
          patch.object(PoseDetector, "find_pose", lambda self, img, draw: img),
          patch.object(PoseDetector, "find_position", lambda self, img, draw: self.current)):
        for dataset in ("openpose", "control"):
            for name, view, exercise, truth, points, times, w, h in source.inputs(dataset):
                analyzer = FileAnalyzer.analyzer_factories[exercise]()
                work = MotionSession(analyzer, exercise)
                img = np.broadcast_to(np.uint8(0), (h, w, 3))
                for row, t in zip(points, times, strict=True):
                    analyzer.detector.current = [[i, *p] for i, p in enumerate(row.tolist())] if row.any() else []
                    work.process(img, round(float(t) * 1000))
                result = work.finish()
                summary = result["summary"] or {}
                yield dict(dataset=dataset, id=name, view=view, exercise=exercise, truth=truth,
                           count=summary.get("final_count", 0), score=summary.get("avg_score"),
                           status=result["result_quality"]["status"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lab", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    lab, out = args.lab.resolve(), args.out.resolve()
    if out.is_relative_to(lab) or out.exists():
        raise ValueError("请在数据目录外指定新的 CSV 文件")
    rows = list(controls(lab))
    for group, expected in (("original", 30), ("wrong_exercise", 134), ("clean", 25), ("masked", 25)):
        selected = [r for r in rows if r["view"] == group]
        if len(selected) != expected or len({r["id"] for r in selected}) != expected:
            raise ValueError(f"对照数据不完整 {group}")
        errors = [abs(r["truth"] - r["count"]) for r in selected]
        print(group, len(selected), "absolute_error", sum(errors), "exact", errors.count(0))
    out.parent.mkdir(exist_ok=True, parents=True)
    with out.open("x", encoding="utf-8", newline="") as fp:
        writer = csv.DictWriter(fp, list(rows[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    main()
