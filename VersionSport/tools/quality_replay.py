"""只读工作段回放。开发集选质量门槛，冻结之后才读取 RepCount 与手机计数。"""
import argparse
import csv
import json
from pathlib import Path
from unittest.mock import patch

import numpy as np

import strength_benchmark as frozen
from motion_replay import APP, fitness
from file_analyzer import FileAnalyzer
from motion_session import MotionSession
from vision_core import PoseDetector


def tracks(lab, dataset):
    if dataset == "development":
        for name, _, exercise, truth, x, times, w, h in fitness(lab, ["val"], False):
            if exercise in ("squat", "pushup"):
                yield name, "clean", exercise, truth, x, times, w, h
        return
    for row in frozen.paired_inputs(dataset):
        if row[1] in ("clean", "masked"):
            yield row


def replay(lab, dataset):
    labels = {}
    if dataset == "repcount":
        labels = {r["id"]: r for r in frozen.table(frozen.ROOT / dataset / "labels.csv")}
    with (patch.object(PoseDetector, "__init__", return_value=None),
          patch.object(PoseDetector, "find_pose", lambda self, img, draw: img),
          patch.object(PoseDetector, "find_position", lambda self, img, draw: self.current)):
        for name, view, exercise, truth, points, times, w, h in tracks(lab, dataset):
            analyzer = FileAnalyzer.analyzer_factories[exercise]()
            work = MotionSession(analyzer, exercise)
            image = np.broadcast_to(np.uint8(0), (h, w, 3))
            events = []
            for i, (t, row) in enumerate(zip(times, points, strict=True)):
                analyzer.detector.current = [[j, *p] for j, p in enumerate(row.tolist())] if row.any() else []
                observed = work.process(image, round(float(t) * 1000))
                if observed["count"] > len(events):
                    # 动作峰值在统一毫秒时钟上。匹配时还原对应的原片 PTS，避免标注边界舍入。
                    idx = np.searchsorted(times[:i+1], analyzer.reps.peak_time + work.first / 1000 - .00051)
                    events.append(float(times[idx]))
            final = work.finish()
            stats = final["result_quality"]
            obs = stats["observations"]
            summary = final["summary"] or {}
            match = ""
            if labels:
                audit = json.loads((frozen.ROOT / dataset / "audit" / (name + ".json")).read_text("utf-8"))
                match = frozen.matches(events, labels[name], audit["fps"])
            count = summary.get("final_count", 0)
            assert len(events) == count
            yield dict(dataset=dataset, view=view, id=name, exercise=exercise, truth=truth, count=count,
                       matched=match, error=count-truth, status=stats["status"], reasons="|".join(stats["reasons"]),
                       active=round(summary.get("duration_seconds", 0)*1000/max(1, obs["span_ms"]), 4), **obs)


def report(rows, status):
    group = [r for r in rows if status in ("all", r["status"])]
    result = dict(clips=len(group), share=round(len(group) / len(rows), 5))
    if not group:
        return result
    error = [abs(r["error"]) for r in group]
    truth = sum(r["truth"] for r in group)
    count = sum(r["count"] for r in group)
    result.update(exact=error.count(0), off_over_one=sum(n > 1 for n in error),
                  zero=sum(r["count"] == 0 for r in group), mae=round(sum(error)/len(error), 5),
                  truth=truth, count=count)
    if group[0]["matched"] != "":
        matched = sum(r["matched"] for r in group)
        result.update(matched=matched, missed=truth-matched, extra=count-matched,
                      precision=round(matched/count, 5) if count else None, recall=round(matched/truth, 5))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lab", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--development", action="store_true")
    args = parser.parse_args()
    lab = args.lab.resolve()
    out = args.out.resolve()
    if out.is_relative_to(lab) or out.is_relative_to(APP / "reports" / "motion-v2"):
        raise ValueError("不能向数据源或历史报告写入")
    frozen.ROOT = lab / "motion-v2"
    out.mkdir(exist_ok=True, parents=True)
    for dataset in (("development",) if args.development else ("repcount", "phone")):
        rows = list(replay(lab, dataset))
        with (out / (dataset + "-quality.csv")).open("w", encoding="utf-8", newline="") as fp:
            writer = csv.DictWriter(fp, list(rows[0]), lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
        metrics = {}
        for view in sorted(set(r["view"] for r in rows)):
            for exercise in ("all", "squat", "pushup"):
                group = [r for r in rows if r["view"] == view and exercise in ("all", r["exercise"])]
                metrics[view + "/" + exercise] = {
                    s: report(group, s) for s in ("all", "trusted", "review", "unavailable")}
            print(dataset, view, metrics[view + "/all"]["all"])
        (out / (dataset + "-metrics.json")).write_text(
            json.dumps(metrics, indent=2, allow_nan=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
