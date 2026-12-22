"""在无私有配置的副本中用原片验证小程序试做。仅导出计数及页面状态。"""
import argparse
import asyncio
import csv
import hashlib
import json
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch


def trial_driver(source):
    """只修改临时 Node 驱动的入口与状态读取。页面、编码器和计分器不修改。"""
    changes = [
        ('page.onLoad({ exerciseType })',
         "page.onLoad({ exerciseType, trialOnly: mode === 'from-plan' ? '1' : '0', lens: 'front' })"),
        ('await page.startTraining()', """await page.startTrial()
    if (!page.session || !page.session.trial) throw Error('未进入试做')"""),
        ('else page.toggleAnalysis()', 'else page.stopTrial()'),
        ('    reply()', """    const d = page.data
    if (d.hasResult || d.recordSaved || d.currentScore !== '--' || d.count || page.savedSummary) {
      throw Error('试做错误地显示正式成绩或生成记录')
    }
    if (d.trialDone) {
      if (page.session || d.training || d.starting || d.liveConnected) throw Error('试做连接未结束')
      messages.push(JSON.stringify({ type: 'test_trial_end', count: d.trialCount, trialOnly: d.trialOnly,
        status: d.liveStatus, feedback: d.feedback }))
    }
    reply()"""),
    ]
    for key, value in changes:
        if source.count(key) != 1:
            raise ValueError('回放驱动已变化，请先核对试做入口')
        source = source.replace(key, value)
    return source


def video(lab, name):
    import lance
    root = lab / 'motion-v2/repcount'
    with (root / 'labels.csv').open(encoding='utf-8') as fp:
        item = next(r for r in csv.DictReader(fp) if r['id'] == name)
    audit = json.loads((root / 'audit' / (name+'.json')).read_text(encoding='utf-8'))
    dataset = lance.dataset(str(root / 'test.lance'))
    with dataset.take_blobs('video_blob', indices=[int(item['index'])])[0] as f:
        blob = f.read()
    if hashlib.sha256(blob).hexdigest() != audit['sha256']:
        raise ValueError('原片校验失败')
    return item['exercise'], blob


async def check(driver, app, lab, scratch, name, mode):
    api = driver.api
    exercise, blob = video(lab, name)
    src = scratch / (name+'.mp4')
    src.write_bytes(blob)

    class TrialCamera(driver.Camera):
        result = None

        async def receive_text(self):
            msg = self.take()
            data = json.loads(msg)
            if data['type'] == 'test_trial_end':
                self.result = data
                raise api.WebSocketDisconnect(code=1000)
            if data['type'] != 'frame' or (not self.messages and not data.get('settle_v1')):
                raise AssertionError('试做结束命令或帧协议不符合预期')
            return msg

    # Camera 按 __file__ 相邻路径加载 Node 驱动。本次仅变更临时驱动查找位置。
    with patch.object(driver, '__file__', str(scratch / 'entry_video.py')):
        cam = TrialCamera(app, mode, exercise, driver.samples(src))
    try:
        with (patch.object(api, 'issue_live', wraps=api.issue_live) as issue,
              patch.object(api, 'confirm_legacy', wraps=api.confirm_legacy) as legacy,
              patch.object(api, 'save_exercise_record', wraps=api.save_exercise_record) as save):
            await api.websocket_analyze(cam, 'trial-'+name, exercise)
            issue.assert_not_called()
            legacy.assert_not_called()
            save.assert_not_called()
    finally:
        cam.release()
    if not cam.result or not cam.messages or any(m['type'] != 'analysis_result' for m in cam.messages):
        raise AssertionError('试做未退出或返回了正式结算')
    if api.active_sessions or cam.result['trialOnly'] != (mode == 'from-plan'):
        raise AssertionError('试做入口或连接清理不符')
    last = cam.messages[-1]
    count = (last.get('summary') or {}).get('final_count', 0)
    if count != cam.result['count'] or count not in (0, 1, 2):
        raise AssertionError('页面与后端试做计数不符')
    if cam.result['status'] == '试做完成' and (
        count != 2 or last.get('result_quality',{}).get('status') != 'trusted'
    ):
        raise AssertionError('错误通过试做')
    return dict(id=name, exercise=exercise, mode=mode, frames=len(cam.messages), last_ms=last['capture_ms'],
                count=count, quality=last.get('result_quality',{}).get('status'),
                status=cam.result['status'], feedback=cam.result['feedback'],
                issued=issue.call_count, legacy=legacy.call_count, saved=save.call_count)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ['app', 'lab', 'out']:
        parser.add_argument('--'+key, required=True, type=Path)
    args = parser.parse_args()
    app, lab, out = [path.resolve() for path in (args.app, args.lab, args.out)]
    if out.is_relative_to(lab) or out.is_relative_to(app) or out.exists():
        raise ValueError('请指定独立的新输出目录')
    tools = app / 'VersionSport/tools'
    sys.path.insert(0, str(tools))
    import entry_video as driver
    driver.init(app)
    out.mkdir(parents=True)
    with tempfile.TemporaryDirectory(dir=out) as folder:
        scratch = Path(folder)
        script = (tools / 'encode_entry.js').read_text(encoding='utf-8')
        (scratch / 'encode_entry.js').write_text(trial_driver(script), encoding='utf-8')
        data = []
        for name, mode in [('stu8_71','realtime'), ('stu10_48','from-plan'), ('stu8_42','realtime')]:
            result = asyncio.run(check(driver, app, lab, scratch, name, mode))
            print(result, flush=True)
            data.append(result)
        with (out / 'trial.csv').open('x', encoding='utf-8', newline='') as fp:
            writer = csv.DictWriter(fp, list(data[0]), lineterminator='\n')
            writer.writeheader()
            writer.writerows(data)


if __name__ == '__main__':
    main()

