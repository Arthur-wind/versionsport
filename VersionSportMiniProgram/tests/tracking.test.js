const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')

let saveStatus, socket, cameraFrame
const { wx, calls } = installWxStub({
  onRequest({ url, success }) {
    const statusCode = url.includes('/save_exercise_record?') ? saveStatus : 200
    success({ statusCode, data: { success: statusCode === 200 } })
  }
})
const { captured } = installMiniProgramRuntime()
const config = require('../utils/config.js')
assert.equal(config.enableUsageTracking, false)
config.enableUsageTracking = true
require('../app.js')
const app = captured.apps[0]
global.getApp = () => app
app.onLaunch()
require('../pages/realtime/realtime.js')
const realtime = captured.pages[0]

const realNow = Date.now
let now = realNow()
beforeEach(() => {
  now += 10000
  Date.now = () => now
  calls.requests.length = 0
  saveStatus = 200
  config.enableUsageTracking = true
  app.applyUserSession({ id: 7 }, { token: 'test-token' })
  const privacy = require('../utils/privacy.js')
  privacy.setConsent('camera', true)
  privacy.setConsent('tracking', true)
  wx.authorize = ({ success }) => success()
  wx.arrayBufferToBase64 = () => 'private-image'
  wx.createCameraContext = () => ({
    onCameraFrame(listener) {
      cameraFrame = () => listener({ data: new ArrayBuffer(4), width: 1, height: 1 })
      return { start() {}, stop() {} }
    }
  })
  wx.connectSocket = () => {
    socket = {
      onOpen(fn) { this.open = fn },
      onMessage(fn) { this.receive = message => fn({ data: JSON.stringify(message) }) },
      onError(fn) { this.error = fn },
      onClose(fn) { this.close = fn },
      send() {}
    }
    return socket
  }
})
afterEach(() => { Date.now = realNow })

const events = () => calls.requests.filter(req => req.url.endsWith('/app/usage/track')).map(req => req.data)
const eventNames = () => events().map(event => event.event_name)
const interaction = (type = 'tap') => ({
  type, currentTarget: { dataset: { id: 'private-id' } }, detail: { value: 'private-text' }
})

function createRealtimePage() {
  return {
    ...realtime, data: { ...realtime.data }, route: 'pages/realtime/realtime',
    setData(patch) { Object.assign(this.data, patch) }
  }
}

test('仅记录真实交互入口和页面访问，不采集路由参数、表单值或 dataset', () => {
  const page = Page({
    route: 'pages/example/example?key=private-route',
    onShow() { return this.openPanel() },
    openPanel() { return 42 },
    onRegisterSubmit(event) { return this.handleSubmit(event) },
    handleSubmit(event) { return event.detail.value },
    sendCurrentInput() {},
    requestUpdates() {},
    onCameraError() {},
    onPageScroll() {}
  })
  assert.equal(page.onShow(), 42)
  page.openPanel(interaction())
  assert.equal(page.onRegisterSubmit(interaction('submit')), 'private-text')
  page.sendCurrentInput(interaction('confirm'))
  page.sendCurrentInput(interaction('input'))
  page.onCameraError(interaction('error'))
  page.onPageScroll(interaction('scroll'))
  for (let i = 0; i < 30; i++) {
    page.requestUpdates()
    page.handleSubmit({ type: 'tap', detail: {} })
  }
  assert.deepEqual(events().map(e => [e.event_type, e.event_name]), [
    ['page_view', 'pages/example/example'], ['tap', 'openPanel'],
    ['submit', 'onRegisterSubmit'], ['confirm', 'sendCurrentInput']
  ])
  assert.doesNotMatch(JSON.stringify(events()), /private-/)
})

test('交错重复点击按用户和页面去重，800ms 后可以再次上报', () => {
  const page = Page({ route: 'pages/demo/demo', openPanel() {}, retry() {} })
  page.openPanel(interaction())
  page.retry(interaction())
  now += 799
  page.openPanel(interaction())
  now++
  page.openPanel(interaction())
  app.applyUserSession({ id: 8 }, { token: 'other-user' })
  require('../utils/privacy.js').setConsent('tracking', true)
  page.openPanel(interaction())
  assert.deepEqual(events().map(e => [e.user_id, e.event_name]), [
    [7, 'openPanel'], [7, 'retry'], [7, 'openPanel'], [8, 'openPanel']
  ])
})

test('开发环境与游客不发送埋点，业务方法仍正常执行', async () => {
  const page = createRealtimePage()
  config.enableUsageTracking = false
  page.onShow()
  page.switchCamera(interaction())
  await page.startTraining()
  socket.open()
  cameraFrame()
  page.onHide()
  assert.equal(page.data.cameraPosition, 'front')
  config.enableUsageTracking = true
  app.clearUserSession()
  page.onShow()
  page.switchCamera(interaction())
  assert.equal(page.data.cameraPosition, 'back')
  assert.deepEqual(events(), [])
})

test('试做校准不记训练或试做操作事件，不上传计数和机位提示', async () => {
  const page = createRealtimePage()
  page.onLoad({ exerciseType: 'squat' })
  page.onShow()
  await page.startTrial(interaction())
  socket.open()
  cameraFrame()
  socket.receive({ type: 'analysis_result', capture_ms: 0, pose_detected: true,
    feedback: 'private-feedback', summary: { final_count: 1 } })
  page.stopTrial(interaction())
  page.onUnload()
  assert.deepEqual(eventNames(), [page.route])
})

test('连续相机帧和 WebSocket 消息仅记一次开始、结束和成功保存，失败重试不重复', async () => {
  const page = createRealtimePage()
  page.onShow()
  page.switchCamera(interaction())
  page.toggleAnalysis(interaction())
  await Promise.resolve()
  socket.open()
  assert.deepEqual(eventNames(), [page.route, 'switchCamera'])
  for (let i = 0; i < 60; i++) {
    now += 300
    cameraFrame()
    cameraFrame()
    socket.receive({ type: 'analysis_result', pose_detected: true, count: 1, score: 88, feedback: 'private-feedback' })
  }
  page.toggleAnalysis(interaction())
  assert.equal(page.savedSummary.score, 88)
  saveStatus = 503
  await page.saveTraining(interaction())
  assert.equal(page.data.recordSaved, false)
  saveStatus = 200
  await Promise.all([page.saveTraining(interaction()), page.saveTraining(interaction())])
  await page.saveTraining(interaction())
  page.onHide()
  page.onUnload()
  assert.equal(page.data.recordSaved, true)
  assert.deepEqual(eventNames(), [page.route, 'switchCamera', 'training_start', 'training_end', 'training_saved'])
  for (const event of events().slice(2)) {
    assert.deepEqual(event, {
      user_id: 7, event_type: 'training', event_name: event.event_name, page_path: page.route, extra: {}
    })
  }
})

test('相机未授权、连接失败或未收到首帧就离开均不记训练', async () => {
  const page = createRealtimePage()
  await page.startTraining()
  socket.error()
  await page.startTraining()
  socket.open()
  page.onHide()
  cameraFrame()
  wx.authorize = ({ fail }) => fail()
  await page.startTraining()
  assert.deepEqual(events(), [])
})

test('断连、隐藏或卸载均结束本次训练，迟到回调和快速重开互不影响', async () => {
  const page = createRealtimePage()
  for (const stop of [() => socket.error(), () => page.onHide(), () => page.onUnload()]) {
    await page.startTraining()
    socket.open()
    cameraFrame()
    stop()
    socket.close()
    cameraFrame()
    page.onUnload()
  }
  assert.deepEqual(eventNames(), Array(3).fill(['training_start', 'training_end']).flat())
})

test('换号后忽略上一个账号的训练回调', async () => {
  const page = createRealtimePage()
  await page.startTraining()
  socket.open()
  cameraFrame()
  app.applyUserSession({ id: 8 }, { token: 'other-user' })
  socket.error()
  assert.deepEqual(eventNames(), ['training_start'])
})

test('末帧结算期间重复结束、相机回调和断连不会多记训练事件', async () => {
  const page = createRealtimePage()
  await page.startTraining()
  socket.open()
  cameraFrame()
  page.toggleAnalysis(interaction())
  page.toggleAnalysis(interaction())
  cameraFrame()
  assert.deepEqual(eventNames(), ['training_start'])
  const result = { type: 'analysis_result', pose_detected: true, score: 82, count: 1 }
  socket.receive(result)
  socket.receive(result)
  socket.close()
  socket.error()
  assert.equal(page.savedSummary.score, 82)
  assert.deepEqual(eventNames(), ['training_start', 'training_end'])
})
