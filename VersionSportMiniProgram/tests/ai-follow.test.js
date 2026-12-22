const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')
const { wx, calls } = installWxStub()
const { appStub, captured } = installMiniProgramRuntime()
const session = require('../core/session.js')
const { setConsent } = require('../utils/privacy.js')
const camera = require('../utils/follow-camera.js')
const devices = []
camera.openFollowCamera = options => {
  const device = { ...options, working: false, closed: false,
    startWork() { this.working = true },
    close() { this.closed = true },
    finish() { return new Promise(resolve => { this.drained = resolve }) }
  }
  devices.push(device)
  return device
}
require('../pages/follow/follow.js')
const originalNow = Date.now
let now, p
const settle = () => new Promise(resolve => setImmediate(resolve))
const stable = { work: false, capture_ready: true, stable: true }
const rep = (receipt, count = 1, score = 86) => ({ work: true, pose_detected: true,
  capture_status: 'ready', receipt, summary: { final_count: count, avg_score: score, duration_seconds: count } })
function tick(ms) { now += ms; p.transition('tick') }
async function load() {
  const def = captured.pages[0]
  p = { ...def, data: structuredClone(def.data), setData(data) { Object.assign(this.data, data) } }
  const pending = p.onLoad({ id: 32 })
  calls.requests.at(-1).success({ statusCode: 200, data: { plans: [{
    user_id: 7, id: 32, status: 'pending', title: '实练测试',
    items: [{ exercise_type: 'squat', sets: [{ duration_seconds: 4 }] },
      { exercise_type: 'plank', sets: [{ duration_seconds: 2 }] }]
  }] } })
  await pending
  p.onShow()
}
beforeEach(async () => {
  now = 3000
  Date.now = () => now
  session.set({ id: 7 }, { token: 't7' })
  appStub.followDrafts = null
  devices.length = 0
  wx.authorize = o => o.success()
  setConsent('camera', true)
  await load()
})
afterEach(() => {
  p.onUnload()
  Date.now = originalNow
})
async function start() {
  await p.enableAI()
  assert.equal(p.data.phase, 'prepare')
  p.cameraReady()
  p.cameraReady()
  assert.equal(devices.length, 1)
  tick(5000)
  return devices[0]
}

test('跟练准备页仅为计划内支持的动作提供试做，返回后不启动计时，也不继承试做成绩', async () => {
  calls.navigations.length = 0
  const open = id => p.openTrial({ currentTarget: { dataset: { id } } })
  assert.deepEqual(p.data.trialOptions.map(item => item.id), ['squat'])
  open('plank')
  open('pushup')
  assert.equal(calls.navigations.length, 0)
  p.chooseLens()
  open('squat')
  assert.equal(calls.navigations[0].opts.url, '/pages/realtime/realtime?trialOnly=1&exerciseType=squat&lens=back')
  p.onHide()
  p.onShow()
  assert.equal(p.state.phase, 'ready')
  assert.deepEqual(p.segments, [])
  assert.equal(devices.length, 0)
  const a = await start()
  open('squat')
  assert.equal(calls.navigations.length, 1)
  assert.equal(a.working, false)
  assert.equal(p.data.groupCount, 0)
  a.onResult({ work: false, pose_detected: false, capture_status: 'missing', capture_ms: 0,
    capture_quality: { required: 4, visible: 3, missing: ['髋部'], reason: 'occluded' } })
  assert.match(p.data.captureHint, /髋部.*移开遮挡/)
})

test('跟练新协议只存已确认的片段，降级保留原因，旧高分或迟到凭证不进入打卡', async () => {
  const first = await start()
  const ready = { ...stable, supports_finish: true }
  const preview = { ...rep(null), result_quality: { status: 'trusted', reasons: [] } }
  first.onResult(ready)
  first.onResult(preview)
  assert.equal(p.data.groupCount, 1)
  assert.equal(p.segments.length, 0)
  tick(1000)
  p.pause()
  first.onResult({ ...preview, type: 'final_result', receipt: 'valid' })
  first.drained()
  await settle()
  p.resume()
  p.cameraReady()
  const again = devices[1]
  again.onResult(ready)
  again.onResult(preview)
  p.pause()
  again.onResult({ ...preview, type: 'final_result', result_quality: { status: 'review', reasons: ['occlusion'] } })
  again.drained()
  await settle()
  again.onResult({ ...preview, type: 'final_result', receipt: 'late' })
  assert.match(p.data.qualityNotes.join(''), /遮挡/)
  assert.equal(p.data.groupCount, 1)
  p.useTimer()
  tick(3000)
  p.skipRest()
  tick(2000)
  const save = p.submit()
  const request = calls.requests.at(-1)
  assert.deepEqual(request.data.receipts, ['valid'])
  request.success({ statusCode: 200, data: { success: true, follow_status: 'saved' } })
  await save
})

test('跟练未收到正式结算则本段不评级，暂停后可改计时，恢复草稿可见原因', async () => {
  const first = await start()
  first.onResult({ ...stable, supports_finish: true })
  first.onResult({ ...rep(null), result_quality: { status: 'trusted', reasons: [] } })
  p.pause()
  first.drained()
  await settle()
  assert.equal(p.data.groupScore, '—')
  assert.equal(p.segments.length, 0)
  p.onUnload()
  await load()
  assert.match(p.data.qualityNotes.join(''), /未确认/)
  p.useTimer()
  assert.equal(p.data.ai, false)
})

test('平板支撑按后端确认的有效秒数显示，跨秒舍入不会多算，结算后可核对延迟', async () => {
  const first = await start()
  first.onResult(stable)
  for (let i = 0; i < 4; i++) {
    first.onResult(rep('one'))
    tick(1000)
  }
  first.drained()
  await settle()
  p.skipRest()
  p.cameraReady()
  const camera = devices[1]
  camera.onResult({ ...stable, supports_finish: true })
  const preview = { ...rep(null), credited_seconds: 1.99,
    summary: { final_count: 1, duration_seconds: 2, avg_score: 81.23 },
    result_quality: { status: 'trusted', reasons: [], observations: { effective_fps: 8 } } }
  for (const ms of [40, 130]) {
    camera.onLatency(ms)
    camera.onResult(preview)
    assert.equal(p.data.groupCount, 1)
    assert.equal(p.data.groupScore, '81.23')
    tick(1000)
  }
  camera.onResult({ ...preview, type: 'final_result', receipt: 'hold' })
  camera.drained()
  await settle()
  assert.match(p.data.results[1], /^1 秒有效支撑/)
  assert.match(p.data.results[1], /81\.23 分/)
  assert.match(p.data.qualityDetails, /有效 8 帧.*40\/130 毫秒/)
  assert.equal(p.data.autoPauses, 0)
})

test('迟到的定位回包不能开启工作计时，过时的工作帧不能延后自动暂停', async () => {
  const first = await start()
  first.onResult({ ...stable, supports_finish: true }, 900)
  tick(300)
  assert.equal(first.working, false)
  assert.equal(p.state.remaining, 4000)
  first.onResult(stable, 80)
  assert.equal(first.working, true)
  tick(1100)
  first.onResult({ ...rep(null), result_quality: { status: 'review', reasons: ['occlusion'] } }, 1090)
  tick(200)
  assert.equal(p.data.paused, true)
  assert.equal(p.data.autoPauses, 1)
  assert.equal(p.data.draining, false)
  assert.match(p.data.qualityNotes[0], /遮挡/)
})

test('拒绝或取消相机授权不传帧，纯计时跟练仍可开始', async () => {
  setConsent('camera', false)
  const pending = p.enableAI()
  calls.modals.at(-1).success({ confirm: false })
  await pending
  assert.equal(p.data.phase, 'ready')
  assert.equal(devices.length, 0)
  setConsent('camera', true)
  wx.authorize = o => o.fail()
  await p.enableAI()
  assert.match(p.data.captureProblem, /相机/)
  p.start()
  tick(5000)
  assert.equal(p.data.ai, false)
  assert.equal(devices.length, 0)
})

test('起势稳定前冻结工作计时，组间停传并收齐末帧，仅提交每一段最后的成绩凭证', async () => {
  const first = await start()
  tick(2400)
  assert.equal(p.state.remaining, 4000)
  assert.equal(first.working, false)
  first.onResult(stable)
  assert.equal(first.working, true)
  assert.equal(p.data.waiting, false)
  for (let i = 0; i < 4; i++) {
    first.onResult(rep('initial'))
    tick(1000)
  }
  assert.equal(p.data.phase, 'rest')
  assert.equal(p.data.cameraOn, false)
  assert.ok(p.data.draining)
  first.onResult(rep('latest', 2))
  first.drained()
  await settle()
  assert.ok(first.closed)
  p.skipRest()
  p.cameraReady()
  const second = devices[1]
  assert.equal(second.groupIndex, 1)
  assert.equal(second.exerciseType, 'plank')
  first.onResult(rep('late', 4))
  assert.equal(p.data.groupCount, 0)
  second.onResult(stable)
  second.onResult(rep('plank', 1, 78))
  tick(1000)
  second.onResult(rep('plank', 1, 78))
  tick(1000)
  assert.equal(p.data.phase, 'review')
  await p.submit()
  assert.match(calls.requests.at(-1).url, /training-plans\/home/)
  second.drained()
  await settle()
  assert.equal(p.data.courseScore, '82.0')
  assert.match(p.data.results[0], /^2 次/)
  assert.match(p.data.results[1], /^1 秒有效支撑/)
  const saving = p.submit()
  const request = calls.requests.at(-1)
  assert.deepEqual(request.data, { plan_id: 32, seconds: [4, 2], receipts: ['latest', 'plank'] })
  request.success({ statusCode: 200, data: { success: true, follow_status: 'saved', analysis: {
    items: [{ score: 86, count: 2 }, { score: 78, count: 1 }], scored_groups: 2, score: 82
  } } })
  await saving
  assert.equal(p.data.saved, true)
  assert.equal(p.data.scoredGroups, 2)
})

test('跟练参考仅在当前工作组生效，延迟、遮挡、换组和重置后清空', async () => {
  const first = await start()
  const review = { label: 'good', model: 'form-v1' }
  const message = { ...rep('one'), form_review: review, feedback: '保持节奏' }
  first.onResult({ ...stable, form_review: review }, 30)
  assert.equal(p.data.formReview, '')
  first.onResult(message, 30)
  assert.equal(p.data.formReview, '动作接近示范')
  first.onResult({ ...message, form_review: { ...review, label: 'bad' } }, 30)
  assert.equal(p.data.formReview, '建议对照示范复核动作')
  assert.equal(p.data.groupScore, '86.0')
  assert.equal(p.data.captureHint, '保持节奏')
  first.onResult(message, 1200)
  assert.equal(p.data.formReview, '')
  first.onResult(message, 30)
  first.onResult({ ...message, capture_status: 'missing', capture_hint: '请退后' }, 30)
  assert.equal(p.data.captureHint, '请退后')
  assert.equal(p.data.formReview, '')
  for (let i = 0; i < 4; i++) {
    first.onResult(message, 30)
    tick(1000)
  }
  assert.equal(p.data.phase, 'rest')
  assert.equal(p.data.formReview, '')
  first.onResult(message, 30)
  assert.equal(p.data.formReview, '')
  first.drained()
  await settle()
  p.skipRest()
  p.cameraReady()
  first.onResult(message, 30)
  assert.equal(p.data.formReview, '')
  const second = devices[1]
  second.onResult(stable, 30)
  second.onResult(message, 30)
  assert.ok(p.data.formReview)
  p.pause()
  assert.equal(p.data.formReview, '')
  p.reset()
  calls.modals.at(-1).success({ confirm: true })
  assert.equal(p.data.phase, 'ready')
  assert.equal(p.data.formReview, '')
  assert.equal(p.segments.length, 0)
})

test('持续丢失自动暂停，重连须再次定位，已完成的片段保留且不重复', async () => {
  const first = await start()
  first.onResult(stable)
  first.onResult(rep('one'))
  tick(1000)
  first.onResult({ work: true, pose_detected: false, capture_status: 'missing' })
  tick(300)
  assert.equal(p.data.paused, true)
  assert.ok(first.closed)
  assert.match(p.data.captureProblem, /暂停/)
  assert.equal(p.data.autoPauses, 1)
  const remaining = p.state.remaining
  p.resume()
  p.cameraReady()
  const again = devices[1]
  tick(2000)
  assert.equal(p.state.remaining, remaining)
  assert.equal(p.data.groupCount, 1)
  again.onResult(stable)
  again.onResult(rep('two'))
  assert.equal(p.data.groupCount, 2)
  p.onHide()
  assert.ok(again.closed)
  assert.equal(p.data.cameraOn, false)
  p.onUnload()
  await load()
  assert.equal(p.data.paused, true)
  assert.equal(p.segments.length, 2)
  setConsent('camera', false)
  p.resume()
  assert.equal(p.data.paused, true)
  p.useTimer()
  assert.equal(p.data.ai, false)
  assert.equal(p.data.paused, false)
  assert.equal(devices.length, 2)
})

test('相机断连与换号不继续计时，旧的回包不写入新会话', async () => {
  const first = await start()
  first.onError('网络中断')
  assert.equal(p.data.paused, true)
  assert.equal(p.data.captureProblem, '网络中断')
  session.set({ id: 8 }, { token: 't8' })
  p.onShow()
  first.onResult(rep('old'))
  assert.deepEqual(p.segments, [])
  assert.equal(p.data.ai, false)
  assert.equal(p.data.title, '')
})

test('按实际回传的采样时间提示帧率过低，恢复平稳后消除提示', async () => {
  const a = await start()
  for (const ms of [0, 400, 800, 1200]) a.onResult({ work: false, capture_ms: ms })
  assert.equal(p.data.slowSampling, true)
  for (let i = 1; i <= 12; i++) a.onResult({ work: false, capture_ms: 1200 + i * 100 })
  assert.equal(p.data.slowSampling, false)
  assert.equal(p.data.sampleRate, 10)
})

test('跟练提示所需关键点和缺失部位，自动暂停后保留调整提示', async () => {
  const a = await start()
  a.onResult({ ...stable, capture_quality: { visible: 4, required: 4 } })
  assert.equal(p.data.visibility, '关键点 4/4')
  a.onResult({ work: true, pose_detected: false, capture_status: 'missing',
    capture_hint: '请让膝盖入镜', capture_quality: { visible: 3, required: 4 } })
  assert.equal(p.data.visibility, '关键点 3/4')
  tick(1300)
  assert.equal(p.data.paused, true)
  assert.match(p.data.captureProblem, /膝盖/)
})

test('失效成绩不静默丢弃，用户确认后仅保存计时', async () => {
  const first = await start()
  first.onResult(stable)
  first.onResult(rep('expired'))
  tick(1000)
  first.onError('断开')
  p.useTimer()
  tick(3000)
  p.skipRest()
  tick(2000)
  const save = p.submit()
  calls.requests.at(-1).success({ statusCode: 422, data: { message: '凭证已过期' } })
  await save
  assert.equal(p.data.receiptError, true)
  p.submitTimeOnly()
  calls.modals.at(-1).success({ confirm: true })
  assert.deepEqual(calls.requests.at(-1).data, { plan_id: 32, seconds: [4, 2] })
  calls.requests.at(-1).success({ statusCode: 200, data: { success: true, follow_status: 'saved' } })
  await settle()
  assert.equal(p.data.saved, true)
  assert.equal(p.data.aiUsed, false)
})
