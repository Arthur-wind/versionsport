"""本地视频或固定轨迹的逐次复盘。静态报告不含视频、骨架和源文件路径。"""

import argparse
from collections import Counter
import csv
import hashlib
import json
from math import isfinite
from pathlib import Path
import sys
from unittest.mock import patch

import numpy as np


HERE = Path(__file__).resolve().parent
APP = HERE.parent
EPS = 1e-6  # 原片帧号的舍入容差，与 strength_benchmark.matches 一致


def assign(bounds, peaks, fps):
    """按峰值时间匹配公开周期。相邻周期共享边界时优先前一段，保留所有孤立预测。"""
    if (not isfinite(fps) or fps <= 0 or len(bounds) % 2
            or any(not isfinite(x) or x < 0 for x in (*bounds, *peaks))
            or sorted(bounds) != bounds or sorted(peaks) != peaks):
        raise ValueError("检查源帧率、标注边界和峰值顺序")
    nxt = 0
    for j in range(0, len(bounds), 2):
        while nxt < len(peaks) and peaks[nxt] * fps < bounds[j] - EPS:
            yield None, nxt
            nxt += 1
        if nxt < len(peaks) and peaks[nxt] * fps <= bounds[j+1] + EPS:
            yield j // 2, nxt
            nxt += 1
        else:
            yield j // 2, None
    for extra in range(nxt, len(peaks)):
        yield None, extra


def evidence(frames):
    """记录窗口内共现现象。只概括可观察状态，不推测动作质量或漏计原因。"""
    losses = Counter(f["issue"] for f in frames if f["issue"])
    missing = Counter(part for f in frames for part in f["missing"])
    valid = len(frames) - sum(losses.values())
    if not frames:
        signal = "窗口内无采样"
    elif not valid:
        signal = "无有效帧"
    elif losses:
        signal = "部分帧不可用"
    elif not any(f["armed"] for f in frames):
        signal = "未见起势状态"
    elif not any(f["turn"] for f in frames):
        signal = "未见已确认转折"
    else:
        signal = "观察到转折状态"
    return dict(frames=len(frames), valid=valid, signal=signal,
                issues=dict(losses), joints=dict(missing))


def events(frames, predictions, bounds, fps):
    peaks = [p[0] for p in predictions]
    # MM-Fit 只有组总数。未标注的预测不得计成额外计次。
    pairs = (assign(bounds, peaks, fps) if bounds is not None
             else ((None, k) for k in range(len(peaks))))
    for ref, pred in pairs:
        left, right = bounds[ref*2:ref*2+2] if ref is not None else (None, None)
        if ref is not None:
            kind = "matched" if pred is not None else "missed"
            window = [f for f in frames if left-EPS <= f["t"]*fps <= right+EPS]
        else:
            kind = "extra" if bounds is not None else "unlabelled"
            window = [f for f in frames if f["t"] == peaks[pred]]
        peak, end = predictions[pred] if pred is not None else (None, None)
        yield dict(kind=kind, ref=None if ref is None else ref+1,
                   prediction=None if pred is None else pred+1,
                   start_frame=left, end_frame=right,
                   start_s=None if left is None else round(left/fps, 6),
                   end_s=None if right is None else round(right/fps, 6),
                   peak_s=peak, return_s=end, **evidence(window))


def frame_evidence(t, result, reps):
    quality = result["capture_quality"]
    valid = result["pose_detected"] and quality["visible"] >= quality["required"]
    return dict(t=t, issue=None if valid else quality["reason"],
                missing=quality["missing"], armed=reps.start is not None,
                turn=reps.peak is not None)


def observe(analyzer, work, points, times, w, h):
    image = np.broadcast_to(np.uint8(0), (h, w, 3))
    predictions, frames = [], []
    for i, (t, row) in enumerate(zip(times, points, strict=True)):
        analyzer.detector.current = [[j, *p] for j, p in enumerate(row.tolist())] if row.any() else []
        result = work.process(image, round(float(t) * 1000))
        reps = analyzer.reps
        if result["count"] > len(predictions):
            # 与 quality_replay 同样从毫秒时钟还原原片 PTS，不用回位时刻代替转折。
            idx = np.searchsorted(times[:i+1], reps.peak_time + work.first / 1000 - .00051)
            predictions.append((float(times[idx]), float(t)))
        if result["count"] != len(predictions):
            raise ValueError("逐帧计数跳变")
        frames.append(frame_evidence(float(t), result, reps))
    final = work.finish()
    if (final["summary"] or {}).get("final_count", 0) != len(predictions):
        raise ValueError("结算计数与逐帧记录不一致")
    return frames, predictions, final["result_quality"]


def collect(lab, development=False, masked=False):
    # 冻结脚本使用同目录的绝对导入。运行时显式定位隔离副本，避免加载其他项目。
    with patch.object(sys, "path", [str(HERE), str(APP), *sys.path]):
        from quality_replay import frozen, tracks
        from file_analyzer import FileAnalyzer
        from motion_session import MotionSession
        from vision_core import PoseDetector

    root = lab / "motion-v2" / "repcount"
    dataset = "development" if development else "repcount"
    labels = {} if development else {r["id"]: r for r in frozen.table(root / "labels.csv")}
    clips = []
    with (patch.object(frozen, "ROOT", root.parent),
          patch.object(PoseDetector, "__init__", return_value=None),
          patch.object(PoseDetector, "find_pose", lambda self, img, draw: img),
          patch.object(PoseDetector, "find_position", lambda self, img, draw: self.current)):
        for stem, view, exercise, truth, points, times, w, h in tracks(lab, dataset):
            if view == "masked" and not masked:
                continue
            analyzer = FileAnalyzer.analyzer_factories[exercise]()
            work = MotionSession(analyzer, exercise)
            frames, preds, quality = observe(analyzer, work, points, times, w, h)
            bounds, fps, source_hash = None, None, None
            duration = float(times[-1])
            if not development:
                audit = json.loads((root / "audit" / (stem + ".json")).read_text("utf-8"))
                bounds = json.loads(labels[stem]["cycle_bounds_json"])
                fps, source_hash = audit["fps"], audit["sha256"]
                duration = audit["decoded"] / fps
                if len(bounds) != 2*truth or audit["id"] != stem:
                    raise ValueError(f"标注或来源不一致 {stem}")
            rows = list(events(frames, preds, bounds, fps))
            if not development:
                n = frozen.matches([p for p, _ in preds], labels[stem], fps)
                if n != sum(r["kind"] == "matched" for r in rows):
                    raise ValueError(f"与冻结匹配规则不一致 {stem}")
            clips.append(dict(id=stem, view=view, exercise=exercise, truth=truth,
                              count=len(preds), quality=quality, duration_s=duration,
                              fps=fps, source_sha256=source_hash, events=rows))
    expected = 18 if development else (68 if masked else 34)
    if len({(r["id"], r["view"]) for r in clips}) != len(clips) or len(clips) != expected:
        raise ValueError("回放集合不完整")
    return dict(dataset=dataset, clips=clips)


def review_bounds(source, stem, digest, duration):
    """只接受用户明确指定的整段人工复核，使用秒，不从总数反推窗口。"""
    if (not isinstance(source, dict) or source.get("schema") != "vs-review-1" or
            source.get("dataset") != "local" or source.get("id") != stem or
            source.get("source_sha256") != digest or not isinstance(source.get("intervals"), list)
            or not source["intervals"]):
        raise ValueError("标注与视频、动作或版本不匹配，或缺少完整标注")
    spans = []
    for row in source["intervals"]:
        if not isinstance(row, dict) or row.get("type") not in ("完整周期", "休息", "画外中断"):
            raise ValueError("存在待复核或未知标注，请完成复核再评测")
        a, b = row.get("start_s"), row.get("end_s")
        if (not all(type(t) in (int, float) and isfinite(t) for t in (a, b))
                or not 0 <= a < b <= duration + .001):
            raise ValueError("人工标注时间无效")
        spans.append((a, b, row["type"]))
    spans.sort()
    if any(prev[1] > nxt[0] for prev, nxt in zip(spans, spans[1:])):
        raise ValueError("人工标注区间重叠")
    return [t for a, b, kind in spans if kind == "完整周期" for t in (a, b)]


def local_clip(video, exercise, reference=None):
    """复用上传分析的真实解码、采样、末帧补看和计分。只在本地 CLI 进程挂接观测。"""
    with patch.object(sys, "path", [str(APP), *sys.path]):
        import file_analyzer
        from motion_session import MotionSession
    if not video.is_file() or exercise not in ("squat", "pushup"):
        raise ValueError("请选择本地深蹲或俯卧撑视频")
    frames, predictions = [], []

    class ObservedSession(MotionSession):
        def process(self, image, capture_ms, draw=False):
            result = super().process(image, capture_ms, draw)
            t = (capture_ms-self.first)/1000
            reps = self.analyzer.reps
            frames.append(frame_evidence(t, result, reps))
            if result["count"] == len(predictions)+1:
                predictions.append((reps.peak_time, t))
            if result["count"] != len(predictions):
                raise ValueError("采样记录与计次结果不一致")
            return result

    raw = video.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    stem = exercise + "-" + digest[:12]
    with patch.object(file_analyzer, "MotionSession", ObservedSession):
        result = file_analyzer.FileAnalyzer().analyze_video(raw, exercise)
    quality = result.get("result_quality", {})
    if len(frames) < 2 or {"truncated", "missing_clock"}.intersection(quality.get("reasons", [])):
        raise ValueError(result.get("error") or "片段不完整或缺少时间戳，无法逐次复核")
    summary = result.get("summary", {})
    if summary.get("final_count", 0) != len(predictions):
        raise ValueError("计次结果未完整结算")
    duration = max(frames[-1]["t"], summary.get("video_duration_seconds", 0))
    bounds = None
    ref_hash = None
    if reference:
        data = reference.read_bytes()
        ref_hash = hashlib.sha256(data).hexdigest()
        bounds = review_bounds(json.loads(data), stem, digest, duration)
    rows = list(events(frames, predictions, bounds, 1))
    for row in rows:
        # 本地标注为源时间秒数，不能用标称帧率还原变帧率视频的帧号。
        row["start_frame"] = row["end_frame"] = None
    clip = dict(id=stem, view="clean", exercise=exercise, truth=None if bounds is None else len(bounds)//2,
                count=len(predictions), quality=quality, duration_s=duration, fps=summary.get("fps"),
                source_sha256=digest, reference_sha256=ref_hash, events=rows)
    return dict(dataset="local", clips=[clip])


def write_report(report, out, lab):
    out = out.resolve()
    protected = [lab.resolve(), APP.parent / ".vs-motion-lab",
                 *(APP / "reports" / f"motion-v{i}" for i in (1, 2, 3))]
    if any(out.is_relative_to(p.resolve()) for p in protected):
        raise ValueError("不能写入数据源或历史报告")
    paths = [out / ("diagnosis" + ext) for ext in (".html", ".json", "-events.csv")]
    if any(path.exists() for path in paths):
        raise FileExistsError("诊断报告已经存在，请选择新位置")
    data = json.dumps(report, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    template = (HERE / "motion_diagnose.html").read_text("utf-8")
    if template.count("<!--DATA-->") != 1:
        raise ValueError("报告模板缺少唯一数据槽")
    html = template.replace("<!--DATA-->", data.replace("<", r"\u003c"))
    out.mkdir(parents=True, exist_ok=True)
    for path, contents in zip(paths[:2], (html, data), strict=True):
        with path.open("x", encoding="utf-8", newline="") as f:
            f.write(contents + "\n")
    fields = ("kind", "ref", "prediction", "start_frame", "end_frame", "start_s", "end_s",
              "peak_s", "return_s", "frames", "valid", "signal", "issues", "joints")
    with paths[2].open("x", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, ["id", "view", "exercise", "status", *fields], lineterminator="\n")
        writer.writeheader()
        for clip in report["clips"]:
            for row in clip["events"]:
                writer.writerow({**{k: clip[k] for k in ("id", "view", "exercise")},
                                 "status": clip["quality"]["status"], **row,
                                 **{k: json.dumps(row[k], ensure_ascii=False, sort_keys=True)
                                    for k in ("issues", "joints")}})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--lab", type=Path)
    source.add_argument("--video", type=Path, help="本地原片，无需已有数据集")
    parser.add_argument("--exercise", choices=("squat", "pushup"))
    parser.add_argument("--complete-reference", type=Path, help="确认已标完整段的本地复核 JSON")
    parser.add_argument("--out", type=Path, required=True)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--development", action="store_true", help="仅 MM-Fit 验证分区，无逐次参考")
    group.add_argument("--masked", action="store_true", help="附带配对模拟遮挡轨迹")
    args = parser.parse_args()
    if args.video:
        if not args.exercise or args.masked or args.development:
            parser.error("本地视频请指定 --exercise，不能与数据集选项混用")
        report = local_clip(args.video, args.exercise, args.complete_reference)
    else:
        if args.exercise or args.complete_reference:
            parser.error("--exercise 和 --complete-reference 仅适用于 --video")
        report = collect(args.lab.resolve(), args.development, args.masked)
    write_report(report, args.out, args.lab or APP.parent / ".vs-motion-lab")
    for view in sorted({c["view"] for c in report["clips"]}):
        clips = [c for c in report["clips"] if c["view"] == view]
        print(report["dataset"], view, len(clips), "clips",
              dict(Counter(e["kind"] for c in clips for e in c["events"])))


if __name__ == "__main__":
    main()
