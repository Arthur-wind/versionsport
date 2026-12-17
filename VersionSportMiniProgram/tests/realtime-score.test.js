const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')
const { exerciseOptions } = require('../utils/exercises.js')

let now, socket, frame, saveResponse, stopped, statusCode
const realNow = Date.now
const { wx, calls } = installWxStub({
  onRequest({ success }) { success({ statusCode, data: saveResponse }) }
})
const { captured } = installMiniProgramRuntime()
require('../app.js')
const app = captured.apps[0]
global.getApp = () => app
app.onLaunch()
require('../pages/realtime/realtime.js')
const definition = captured.pages[0]

beforeEach(() => {
  now = 10000
  stopped = 0
  statusCode = 200
  Date.now = () => now
  calls.requests.length = calls.toasts.length = calls.navigations.length = 0
  saveResponse = { success: true }
  app.applyUserSession({ id: 7 }, { token: 'initial' })
  require('../utils/privacy.js').setConsent('camera', true)
  wx.authorize = ({ success }) => success()
  wx.arrayBufferToBase64 = () => 'AAAAAA=='
  wx.createCameraContext = () => ({
    onCameraFrame(listener) {
      frame = (step = 300) => {
        now += step
        listener({ data: new ArrayBuffer(4), width: 1, height: 1 })
      }
      return { start() {}, stop() { stopped++ } }
    }
  })
  socket = null
  wx.connectSocket = () => {
    socket = {
      sent: [],
      onOpen(fn) { this.open = fn },
      onMessage(fn) {
        this.result = data => fn({ data: JSON.stringify({ type: 'analysis_result', pose_detected: true, ...data }) })
      },
      onError(fn) { this.error = fn },
      onClose(fn) { this.close = event => { this.closed = true; fn(event) } },
      send({ data }) { this.sent.push(JSON.parse(data)) }
    }
    return socket
  }
})
afterEach(() => { Date.now = realNow })

function createPage(t, exerciseType) {
  const page = {
    ...definition, data: { ...definition.data }, route: 'pages/realtime/realtime',
    setData(patch) { Object.assign(this.data, patch) }
  }
  page.onLoad({ exerciseType })
  page.onShow()
  t.after(() => page.onUnload())
  return page
}

async function start(t, exerciseType = 'squat') {
  const page = createPage(t, exerciseType)
  await page.startTraining()
  socket.open()
  return page
}

const summary = {
  avg_score: 86.73, detailed_scores_avg: { angle: 94.52, speed: 67.1 },
  final_count: 2, duration_seconds: 8.56, most_common_feedback: '控制下降速度'
}

test('未完成往返只显示阶段与反馈，收到 summary 字段后不能退回逐帧评分', async t => {
  const page = await start(t)
  frame()
  socket.result({ stage: 'down', score: 99, count: 1, detailed_scores: { angle: 99 }, feedback: '继续下蹲', summary: null })
  assert.equal(page.data.stage, '蹲下')
  assert.equal(page.data.feedback, '继续下蹲')
  assert.equal(page.data.currentScore, '--')
  assert.deepEqual(page.data.scoreItems, [])
  assert.equal(page.data.count, 0)
  frame()
  socket.result({ stage: 'up', score: 95 })
  assert.equal(page.data.stage, '起点')
  page.toggleAnalysis()
  assert.equal(page.data.hasResult, false)
  assert.match(page.data.feedback, /完整动作/)
  await page.saveTraining()
  assert.equal(calls.requests.length, 0)
})

test('动态动作展示最近完成的均分，末帧跟踪丢失不丢成绩，提交保留小数与汇总反馈', async t => {
  const page = await start(t)
  frame()
  socket.result({ stage: 'ready', score: 100, summary: { ...summary, avg_score: 75, final_count: 1 } })
  assert.equal(page.data.currentScore, 75)
  frame()
  socket.result({ stage: 'down', feedback: '继续', score: 27, detailed_scores: { angle: 4 }, count: 3, summary })
  assert.equal(page.data.currentScore, 86.73)
  assert.equal(page.data.count, 2)
  assert.equal(page.data.feedback, '继续')
  assert.deepEqual(page.data.scoreItems.map(item => item.score), [94.52, 67.1])
  frame()
  socket.result({ pose_detected: false, feedback: '请退后一步', summary: null })
  assert.equal(page.data.currentScore, '--')
  assert.equal(page.data.stage, '--')
  assert.equal(page.data.feedback, '请退后一步')
  assert.deepEqual(page.data.scoreItems, [])
  page.toggleAnalysis()
  assert.equal(page.data.currentScore, summary.avg_score)
  assert.equal(page.data.duration, 9)
  assert.equal(page.data.feedback, summary.most_common_feedback)
  assert.deepEqual(page.data.scoreItems.map(item => item.score), [94.52, 67.1])
  await page.saveTraining()
  const req = calls.requests[0]
  const url = new URL(req.url)
  assert.equal(url.pathname, '/save_exercise_record')
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    exercise_type: 'squat', score: '86.73', count: '2', duration: '9',
    feedback: summary.most_common_feedback, client_record_key: page.savedSummary.client_record_key
  })
})

test('平板在支撑时显示姿势分，未满一秒不能保存，结束改用有效秒数和均分', async t => {
  const page = await start(t, 'plank')
  frame()
  socket.result({ stage: 'holding', hold_time: 0.9, score: 96, summary: null })
  assert.equal(page.data.stage, '保持')
  assert.equal(page.data.currentScore, 96)
  assert.equal(page.data.holdTime, 0)
  page.toggleAnalysis()
  assert.equal(page.data.hasResult, false)
  assert.match(page.data.feedback, /不足 1 秒/)
  await page.startTraining()
  socket.open()
  frame()
  socket.result({
    stage: 'adjust', feedback: '调整姿势', score: 35, hold_time: 0,
    summary: { ...summary, final_count: 7, duration_seconds: 7.93 }
  })
  assert.equal(page.data.currentScore, 35)
  assert.equal(page.data.stage, '调整')
  assert.equal(page.data.holdTime, 7)
  page.onHide()
  assert.equal(page.data.showPoseScore, false)
  assert.equal(page.data.currentScore, summary.avg_score)
  assert.equal(page.savedSummary.count, 7)
  assert.equal(page.savedSummary.duration, 7)
  assert.equal(page.data.duration, page.data.holdTime)
})

test('up 和 down 按动作对应到达的位置', async t => {
  const labels = {
    squat: ['起点', '蹲下'], lunge: ['起点', '蹲下'], pushup: ['撑起', '下放'],
    bicep_curl: ['伸臂', '屈肘'], shoulder_press: ['推起', '回落']
  }
  for (const [exercise, [up, down]] of Object.entries(labels)) {
    const page = await start(t, exercise)
    frame()
    socket.result({ stage: 'up', summary: null })
    assert.equal(page.data.stage, up)
    frame()
    socket.result({ stage: 'down', summary: null })
    assert.equal(page.data.stage, down)
    page.toggleAnalysis()
  }
})

test('相机帧带相对毫秒数，开合跳最短间隔 150ms，其余动作 300ms，收到回复才发下一帧', async t => {
  for (const { id } of exerciseOptions) {
    const page = await start(t, id)
    const interval = id === 'jumping_jack' ? 150 : 300
    frame(0)
    socket.result({ stage: 'open', summary: null })
    assert.equal(page.data.stage, '展开')
    frame(interval - 1)
    frame(1)
    frame(interval)
    socket.result({ stage: 'closed', summary: null })
    assert.equal(page.data.stage, '收拢')
    frame(1)
    assert.deepEqual(socket.sent.map(message => message.capture_ms), [0, interval, interval * 2 + 1], id)
    socket.result({ summary: null })
    page.toggleAnalysis()
  }
})

test('结束时立即停止取帧，等待已发出的回位帧，重复点击和回调仅结算一次', async t => {
  const page = await start(t)
  frame()
  socket.result({ stage: 'down', summary: null })
  frame()
  page.toggleAnalysis()
  page.toggleAnalysis()
  assert.equal(page.data.finishing, true)
  assert.equal(page.data.hasResult, false)
  assert.equal(stopped, 1)
  assert.ok(!socket.closed)
  frame()
  assert.equal(socket.sent.length, 2)
  socket.result({ stage: 'up', summary })
  socket.result({ summary: { ...summary, avg_score: 1 } })
  socket.error()
  assert.equal(page.data.finishing, false)
  assert.equal(page.data.training, false)
  assert.equal(page.data.hasResult, true)
  assert.equal(page.savedSummary.score, summary.avg_score)
  assert.equal(stopped, 1)
  assert.equal(socket.closed, true)
})

test('末帧等待超时后结算已有成绩，迟到结果不能覆盖', async t => {
  const page = await start(t)
  frame()
  socket.result({ summary })
  frame()
  page.toggleAnalysis()
  assert.ok(!socket.closed)
  await new Promise(resolve => setTimeout(resolve, 1300))
  assert.equal(socket.closed, true)
  assert.equal(page.data.finishing, false)
  assert.match(page.data.liveStatus, /超时/)
  socket.result({ summary: { ...summary, avg_score: 1 } })
  assert.equal(page.savedSummary.score, summary.avg_score)
  assert.equal(stopped, 1)
})

test('等待末帧期间隐藏、离开或检测到换号应立即断开，忽略迟到结果', async t => {
  const page = await start(t)
  frame()
  page.toggleAnalysis()
  page.onHide()
  assert.equal(socket.closed, true)
  assert.equal(page.data.finishing, false)
  socket.result({ summary })
  assert.equal(page.savedSummary, null)

  page.onShow()
  await page.startTraining()
  socket.open()
  frame()
  page.toggleAnalysis()
  app.applyUserSession({ id: 8 }, { token: 'other' })
  socket.result({ summary })
  assert.equal(socket.closed, true)
  assert.equal(page.savedSummary, null)
  assert.equal(page.data.hasResult, false)

  require('../utils/privacy.js').setConsent('camera', true)
  page.onShow()
  await page.startTraining()
  socket.open()
  frame()
  page.toggleAnalysis()
  page.onUnload()
  assert.equal(socket.closed, true)
  socket.result({ summary })
  assert.equal(page.savedSummary, null)
  assert.equal(stopped, 3)
})

test('空时长、缺少计数或零次动作不能生成可保存成绩', async t => {
  const page = await start(t)
  for (const invalid of [{}, { count: 0 }, { count: 'bad' }, { summary: { ...summary, duration_seconds: 0 } }]) {
    frame()
    socket.result({ score: 80, ...invalid })
    assert.ok(!page.session.summary)
  }
  page.toggleAnalysis()
  assert.equal(page.savedSummary, null)
})

test('正在训练的会话被服务端撤销时清除成绩和登录，迟到关闭事件不影响新会话', async t => {
  const page = await start(t)
  frame()
  socket.result({ summary })
  const old = socket
  old.close({ code: 4401 })
  assert.equal(app.isLoggedIn(), false)
  assert.equal(page.data.training, false)
  assert.equal(page.savedSummary, null)
  assert.equal(page.data.hasResult, false)
  assert.equal(calls.navigations.length, 1)
  app.applyUserSession({ id: 8 }, { token: 'other' })
  require('../utils/privacy.js').setConsent('camera', true)
  page.onShow()
  await page.startTraining()
  socket.open()
  old.close({ code: 4401 })
  assert.equal(app.globalData.userId, 8)
  assert.equal(page.data.training, true)
})

test('握手失败时复核登录，服务不可用保留会话，确认 401 才清理', async t => {
  const page = createPage(t, 'squat')
  statusCode = 503
  await page.startTraining()
  socket.error()
  await app.profileRequest.promise
  assert.equal(app.isLoggedIn(), true)
  assert.match(calls.requests[0].url, /user\/profile/)
  statusCode = 401
  await page.startTraining()
  socket.close({ code: 1008 })
  assert.equal(app.isLoggedIn(), false)
  assert.equal(calls.navigations.length, 1)
})

test('旧协议仍可使用逐帧均分，保存返回 success=false 保持可重试并复用训练标识', async t => {
  const page = await start(t)
  frame()
  socket.result({ score: 80, count: 1 })
  frame()
  socket.result({ score: 90, count: 2 })
  page.toggleAnalysis()
  assert.equal(page.savedSummary.score, 85)
  saveResponse = { success: false, message: '未写入记录' }
  await page.saveTraining()
  assert.equal(page.data.recordSaved, false)
  assert.equal(page.data.saving, false)
  assert.equal(calls.toasts.at(-1).title, '未写入记录')
  saveResponse = { success: true }
  await page.saveTraining()
  assert.equal(calls.requests[0].url, calls.requests[1].url)
  assert.equal(page.data.recordSaved, true)
})

test('授权期间退出不能打开连接，换号后停止推帧并丢弃迟到成绩', async t => {
  const page = createPage(t, 'squat')
  const pending = page.startTraining()
  app.clearUserSession()
  await pending
  assert.equal(socket, null)
  app.applyUserSession({ id: 7 }, { token: 'next' })
  await page.startTraining()
  socket.open()
  frame()
  socket.result({ summary })
  app.applyUserSession({ id: 8 }, { token: 'other' })
  frame()
  socket.result({ summary })
  assert.equal(socket.sent.length, 1)
  assert.equal(socket.closed, true)
  assert.equal(page.data.training, false)
  assert.equal(page.data.currentScore, '--')
  assert.equal(page.savedSummary, null)
})

test('同一账号重新登录也不能保存旧会话的成绩', async t => {
  const page = await start(t)
  frame()
  socket.result({ summary })
  page.toggleAnalysis()
  app.clearUserSession()
  app.applyUserSession({ id: 7 }, { token: 'renewed' })
  await page.saveTraining()
  assert.equal(calls.requests.length, 0)
  assert.equal(page.data.hasResult, false)
})

test('保存过程中退出，不向后续用户展示上次保存提示或成绩', async t => {
  const page = await start(t)
  frame()
  socket.result({ summary })
  page.toggleAnalysis()
  const pending = page.saveTraining()
  app.clearUserSession()
  await pending
  assert.equal(calls.toasts.length, 0)
  assert.equal(page.data.recordSaved, false)
  assert.equal(page.data.saving, false)
  assert.equal(page.savedSummary, null)
})
