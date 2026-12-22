"""三入口离线视频回放。只读原片，使用无配置的隔离代码副本和真实小程序编码器。"""
import argparse
import asyncio
import csv
import hashlib
import io
import json
import math
import struct
import subprocess
import sys
import tempfile
from collections import deque
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np


def init(app):
    global api
    if (app / 'VersionSport/.env').exists() or (app / 'VersionSportMiniProgram/project.private.config.json').exists():
        raise ValueError('请使用无私有配置的隔离副本运行')
    sys.path.insert(0, str(app / 'VersionSport'))
    cv2.setNumThreads(1)

    def blocked(*args, **kwargs):
        raise AssertionError('测评禁止连接外部服务')

    def audit(event, args):
        # Windows 上 asyncio 自身使用 loopback socketpair 唤醒事件循环。
        if event == 'socket.connect' and args[1][0] not in ('127.0.0.1', '::1'):
            blocked()

    sys.addaudithook(audit)
    for target, fn in [('mysql.connector.connect', blocked), ('mysql.connector.pooling.MySQLConnectionPool', blocked),
                       ('socket.create_connection', blocked), ('dotenv.load_dotenv', lambda *a, **kw: False)]:
        patch(target, fn).start()
    import api_server as api
    if Path(api.__file__).resolve().parent != app / 'VersionSport':
        raise ValueError('未载入指定版本')
    # 仅模拟授权、读计划、数据库以及外围教练服务。计分与签发均由真实后端执行。
    api._get_app_session = lambda token: {
        'user_id': 7, 'expires_at': datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=1)}
    api._follow_group_duration = lambda *args: 90
    api.save_exercise_record = lambda **kwargs: True
    api.generate_ai_feedback = lambda *a, **kw: ''


class Camera:
    """内存 WebSocket 适配器。不启动 FastAPI 的数据库迁移或任何网络监听。"""
    headers = {'authorization': 'Bearer local-replay'}

    def __init__(self, app, mode, exercise, frames, aligned=None):
        self.frames = frames
        self.buffer = deque()
        self.messages = []
        self.aligned = aligned
        self.stop = False
        self.settle = False
        self.first_encoding = None
        self.proc = subprocess.Popen(['node', str(Path(__file__).with_name('encode_entry.js')),
                                      str(app / 'VersionSportMiniProgram'), mode, exercise],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def event(self, data, image=None):
        line = json.dumps(data).encode()
        self.proc.stdin.write(struct.pack('<I', len(line)) + line)
        if image is not None:
            self.proc.stdin.write(image)
        self.proc.stdin.flush()
        while True:
            header = self.proc.stdout.read(5)
            if len(header) != 5:
                raise RuntimeError('小程序编码器提前退出')
            kind, size = struct.unpack('<BI', header)
            if not kind:
                break
            payload = self.proc.stdout.read(size)
            if len(payload) != size:
                raise RuntimeError('小程序编码器输出中断')
            self.buffer.append(payload.decode() if kind == 1 else payload)

    async def accept(self):
        pass

    async def close(self, code):
        if code not in (1000, 1001):
            raise RuntimeError(f'WebSocket 关闭 {code}')

    def take(self):
        while not self.buffer:
            if self.stop:
                raise api.WebSocketDisconnect(code=1000)
            sample = next(self.frames, None)
            if sample is None:
                self.stop = True
                self.event({'type': 'stop'})
                continue
            self.index, self.ms, self.rgba = sample
            h, w = self.rgba.shape[:2]
            self.event(dict(type='frame', width=w, height=h, ms=self.ms), self.rgba)
        return self.buffer.popleft()

    async def receive(self):
        result = self.take()
        if isinstance(result, str):
            if json.loads(result) == {'type': 'settle_v1'}:
                self.settle = True
            return {'type': 'websocket.receive', 'text': result}
        if self.aligned is not None and result[22]:
            width, height = struct.unpack_from('<HH', result, 4)
            yuv = np.frombuffer(result, np.uint8, offset=24).reshape(height * 3 // 2, width)
            bgr = cv2.cvtColor(yuv, cv2.COLOR_YUV2BGR_I420)
            self.aligned.append((self.index, self.ms, self.rgba, bgr))
        return {'type': 'websocket.receive', 'bytes': result}

    async def receive_text(self):
        message = self.take()
        if not self.messages:
            self.settle = json.loads(message).get('settle_v1') is True
            self.first_encoding = json.loads(message).get('encoding')
        return message

    async def send_json(self, message):
        if message.get('type') == 'error':
            raise RuntimeError(message.get('message'))
        self.messages.append(message)
        self.event(message)

    def release(self):
        # 编码器异常退出时，及时释放尚未耗尽的源视频句柄，Windows 才能清理测试副本。
        if hasattr(self.frames, "close"):
            self.frames.close()
        try:
            if self.proc.poll() is None:
                data = b'{"type":"close"}'
                self.proc.stdin.write(struct.pack('<I', len(data)) + data)
                self.proc.stdin.flush()
            self.proc.stdin.close()
            if self.proc.wait(timeout=8):
                raise RuntimeError('小程序运行环境异常')
        finally:
            if self.proc.poll() is None:
                self.proc.kill()
                self.proc.wait()
            self.proc.stdout.close()


def metric(response, state, frames=None, work_ms=None):
    score = response.get('summary') or {}
    quality = response.get('result_quality') or {}
    enabled = any(response.get(key) for key in ('receipt', 'score_receipt', 'record_saved'))
    return dict(state=state, count=score.get('final_count', 0), avg=score.get('avg_score'), eligible=int(enabled),
                seconds=score.get('duration_seconds'), frames=frames, work_ms=work_ms,
                status=quality.get('status', 'legacy'), reasons='|'.join(quality.get('reasons', [])))


async def camera(args, mode, exercise, frames, aligned=None):
    follow = mode == 'follow'
    cam = Camera(args.app, mode, exercise, frames, aligned)
    try:
        route = api.websocket_follow if follow else api.websocket_analyze
        await route(cam, 'local-' + mode, exercise)
    finally:
        cam.release()
    work = [m for m in cam.messages if m['type'] == 'analysis_result' and m.get('work', True)]
    final = cam.messages[-1]
    settled = final['type'] == 'final_result'
    if args.version == 'after' and not cam.settle:
        raise RuntimeError(f'{mode} {exercise} 未协商结算')
    if mode == 'compact':
        assert cam.first_encoding == 'i420'
    if not work:
        return dict(state='not_ready', count=None)
    if args.version == 'after' and not settled:
        raise RuntimeError(f'{mode} {exercise} 未结算')
    result = metric(final, 'settled' if settled else 'stream', len(work), work[0]['capture_ms'])
    if settled:
        assert result['eligible'] == int(result['status'] == 'trusted')
    return result


async def upload(src, exercise, offline=False):
    if offline:
        return metric(api.file_analyzer.analyze_video(src, exercise), 'offline')
    from starlette.datastructures import Headers
    upload = api.UploadFile(file=io.BytesIO(src), filename='sample.mp4',
                            headers=Headers({'content-type': 'video/mp4'}))
    resp = await api.analyze_video_file(exercise, False, 7, 'replay-sample', upload, None)
    result = json.loads(resp.body)
    if resp.status_code == 200:
        if 'result_quality' in result:
            assert result['record_saved'] == (result['result_quality']['status'] == 'trusted')
        return metric(result, 'ok', result['summary']['analyzed_frames'])
    error = result['error']
    if resp.status_code == 400 and '视频时长超过' in error:
        return dict(state='over_limit', count=None)
    if resp.status_code == 400 and ('未识别' in error or '画面' in error or '入镜' in error
                                    or '拍摄' in error or '拍到' in error or '姿势' in error or '看不清' in error):
        return metric(result, 'no_result')
    raise RuntimeError((resp.status_code, error))


def samples(src, step=1):
    cap = cv2.VideoCapture(str(src))
    fps = cap.get(cv2.CAP_PROP_FPS)
    target = 480
    index = 0
    prev = -1
    try:
        while cap.grab():
            if index % step == 0:
                ok, frame = cap.retrieve()
                if not ok:
                    raise ValueError('无法解码')
                h, w = frame.shape[:2]
                scale = min(1., target / max(w, h))
                size = round(w * scale), round(h * scale)
                frame = cv2.resize(frame, size, interpolation=cv2.INTER_AREA)
                pts = round(cap.get(cv2.CAP_PROP_POS_MSEC))
                if pts <= prev:
                    pts = round(1000 * index / fps)
                if pts <= prev:
                    raise ValueError('时间戳回退')
                prev = pts
                yield index, pts, cv2.cvtColor(frame, cv2.COLOR_BGR2RGBA)
            index += 1
    finally:
        cap.release()


def aligned_file(frames, path, fps):
    # 使用无损 FFV1，模拟上传相同工作时段的抽样画面，避免额外的有损编码误差。
    h, w = frames[0][3].shape[:2]
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*'FFV1'), fps, (w, h))
    if not writer.isOpened():
        raise ValueError('未提供 FFV1 编码器')
    try:
        for _, _, _, bgr in frames:
            writer.write(bgr)
    finally:
        writer.release()
    check = cv2.VideoCapture(str(path))
    try:
        for _, _, _, bgr in frames:
            ok, got = check.read()
            if not ok or not np.array_equal(got, bgr):
                raise ValueError('同窗口像素对照失败')
    finally:
        check.release()
    return path.read_bytes()


def combine(ref, routes):
    row = {'reference': ref}
    counts = []
    for mode, result in routes.items():
        n = result['count']
        if n is not None:
            counts.append(n)
        row.update({mode + '_' + k: v for k, v in result.items()})
        row[mode + '_error'] = n - ref if ref is not None and n is not None else None
    row['spread'] = max(counts) - min(counts) if len(counts) == 3 else None
    return row


async def first_control(args, item, src):
    path = args.first_i420 / (item['id'] + '.json')
    rows = json.loads(path.read_text('utf-8'))
    native = await camera(args, 'compact', item['exercise'], samples(src))
    for row in rows:
        if not row.get('live_frames'):
            continue
        result = native
        if row['mode'] == 'work':
            def cropped():
                start = None
                for index, ms, rgba in samples(src, row['step']):
                    if row['first'] <= index <= row['last']:
                        if start is None:
                            start = ms
                        yield index, ms - start, rgba
            result = await camera(args, 'compact', item['exercise'], cropped())
        assert row['live_frames'] == result['frames']
        row.update({'live_' + key: value for key, value in result.items()})
        if row['reference'] is not None:
            row['live_error'] = result['count'] - row['reference']
        counts = [row.get(route + '_count') for route in ('upload', 'live', 'follow')]
        if None not in counts:
            row['spread'] = max(counts) - min(counts)
    return rows


async def trial(args, item, src):
    if args.first_i420:
        return await first_control(args, item, src)
    exercise = item['exercise']
    ref = item.get('truth')
    recorded = await upload(src.read_bytes(), exercise)
    live = await camera(args, 'live', exercise, samples(src))
    follow = await camera(args, 'follow', exercise, samples(src))
    native = combine(ref, dict(upload=recorded, live=live, follow=follow))
    rows = [{'mode': 'native', **native}]
    if recorded['state'] == 'over_limit':
        off = await upload(src.read_bytes(), exercise, offline=True)
        rows.append({'mode': 'offline', **combine(ref, dict(upload=off, live=live, follow=follow))})
        if ref is not None:
            return rows
    cap = cv2.VideoCapture(str(src))
    fps = cap.get(cv2.CAP_PROP_FPS)
    cap.release()
    step = math.ceil(fps / 8)
    batch = []
    follow = await camera(args, 'follow', exercise, samples(src, step), batch)
    if not batch:
        rows.append(dict(mode='work', follow_state='not_ready'))
        return rows
    first = batch[0][0]
    last = batch[-1][0]
    labels = item.get('labels')
    known = (sum(a >= first and b <= last for a, b in zip(labels[::2], labels[1::2]))
             if labels else None)
    live = await camera(args, 'live', exercise, ((i, t - batch[0][1], rgba) for i, t, rgba, _ in batch))
    video = aligned_file(batch, src.with_suffix('.avi'), fps / step)
    recorded = await upload(video, exercise)
    if live['frames'] != len(batch) or follow['frames'] != len(batch):
        raise RuntimeError('工作帧不一致')
    rows.append(dict(mode='work', first=first, last=last, step=step,
                     **combine(known, dict(upload=recorded, live=live, follow=follow))))
    return rows


def process(args, item):
    with tempfile.TemporaryDirectory(dir=args.out) as td:
        src = Path(td) / 'input.mp4'
        if 'index' in item:
            import lance
            dataset = lance.dataset(str(args.lab / 'motion-v2/repcount/test.lance'))
            with dataset.take_blobs('video_blob', indices=[item['index']])[0] as video:
                data = video.read()
            if hashlib.sha256(data).hexdigest() != item['hash']:
                raise ValueError('原视频校验失败')
        else:
            data = (args.lab / 'mendeley/videos' / (item['id'] + '.mp4')).read_bytes()
        src.write_bytes(data)
        result = asyncio.run(trial(args, item, src))
        rows = [dict(row, version=args.version, id=item['id'], exercise=item['exercise']) for row in result]
        (args.out / (item['id'] + '.json')).write_text(json.dumps(rows, allow_nan=False), 'utf-8')
        return item['id'], [(r.get('mode'), r.get('upload_count'), r.get('live_count'), r.get('follow_count'))
                            for r in rows]


def export_rows(args, cases):
    rows = []
    keys = ('state', 'count', 'error', 'avg', 'seconds', 'frames', 'work_ms', 'status', 'reasons', 'eligible')
    columns = ['version', 'id', 'exercise', 'mode', 'reference_basis', 'reference', 'spread',
               'first', 'last', 'step'] + [route + '_' + k for route in ('upload', 'live', 'follow') for k in keys]
    for item in cases:
        data = json.loads((args.out / (item['id'] + '.json')).read_text('utf-8'))
        assert data[0]['mode'] == 'native' and data[0]['reference'] == item.get('truth')
        for row in data:
            assert row['version'] == args.version and row['id'] == item['id']
            assert row['exercise'] == item['exercise']
            if row.get('reference') is None:
                row['reference_basis'] = 'unverified'
            elif row['mode'] == 'work':
                row['reference_basis'] = 'window_estimate'
            else:
                row['reference_basis'] = 'published_total'
            counts = []
            for route in ('upload', 'live', 'follow'):
                n = row.get(route + '_count')
                if n is None:
                    continue
                counts.append(n)
                if row.get('reference') is not None:
                    assert row[route + '_error'] == n - row['reference']
                if row.get(route + '_state') == 'offline' or (route == 'live' and args.version == 'before'):
                    row.pop(route + '_eligible', None)
            assert row.get('spread') == (max(counts) - min(counts) if len(counts) == 3 else None)
            rows.append(row)
    with (args.out / f'video-{args.version}.csv').open('w', encoding='utf-8', newline='') as output:
        writer = csv.DictWriter(output, fieldnames=columns, lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', type=Path, required=True, help='无私有配置的副本根目录')
    parser.add_argument('--lab', type=Path, required=True, help='只读数据目录')
    parser.add_argument('--version', choices=['before', 'after'], required=True)
    parser.add_argument('--out', type=Path, required=True, help='独立临时结果目录')
    parser.add_argument('--workers', type=int, default=3)
    parser.add_argument('--ids', nargs='+')
    parser.add_argument('--collect', action='store_true', help='将已有隔离回放记录校验并汇总，不重新推理')
    parser.add_argument('--first-i420', type=Path, help='首帧对照时，指向正常实验的同版本结果目录')
    args = parser.parse_args()
    args.app, args.lab, args.out = [p.resolve() for p in (args.app, args.lab, args.out)]
    if args.out.is_relative_to(args.lab):
        raise ValueError('评测目录必须独立')
    if args.first_i420 and args.out == args.first_i420.resolve():
        raise ValueError('首帧对照不得覆盖原生结果')
    args.out.mkdir(parents=True, exist_ok=True)
    cases = [dict(id='subject_002_squat_good_diagonal', exercise='squat'),
             dict(id='subject_006_push_up_good_front', exercise='pushup')]
    root = args.lab / 'motion-v2/repcount'
    for row in csv.DictReader((root / 'labels.csv').open(encoding='utf-8')):
        audit = json.loads((root / 'audit' / (row['id'] + '.json')).read_text('utf-8'))
        cases.append(dict(id=row['id'], exercise=row['exercise'], truth=int(row['count']),
                          labels=json.loads(row['cycle_bounds_json']), index=int(row['index']), hash=audit['sha256']))
    if args.ids:
        cases = [case for case in cases if case['id'] in args.ids]
    if not cases:
        raise ValueError('未找到片段')
    if args.collect:
        export_rows(args, cases)
        return
    with ProcessPoolExecutor(max_workers=args.workers, initializer=init, initargs=(args.app,)) as pool:
        jobs = {pool.submit(process, args, case): case['id'] for case in cases}
        errors = []
        for job in as_completed(jobs):
            try:
                print(job.result(), flush=True)
            except Exception as exc:
                print('ERROR', jobs[job], exc, flush=True)
                errors.append(exc)
        if errors:
            raise errors[0]
    if not args.ids:
        export_rows(args, cases)


if __name__ == '__main__':
    main()
