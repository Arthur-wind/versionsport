const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')

let response, onRequest
const { wx, storage, calls } = installWxStub({
  onRequest(request) {
    if (onRequest) return onRequest(request)
    request.success(response)
  }
})
const { captured } = installMiniProgramRuntime()
const config = require('../utils/config.js')
const privacy = require('../utils/privacy.js')
require('../app.js')
const app = captured.apps[0]
global.getApp = () => app
app.onLaunch()
require('../pages/realtime/realtime.js')
require('../pages/privacy/privacy.js')
const [realtime, center] = captured.pages

function signIn(id = 1, extra = {}) {
  app.applyUserSession({ id, login_type: 'account', role: 'normal', ...extra }, { token: 'session-' + id })
}

function show(definition = center) {
  const page = {
    ...definition, data: { ...definition.data },
    route: definition === center ? 'pages/privacy/privacy' : 'pages/realtime/realtime',
    setData(values) { Object.assign(this.data, values) }
  }
  page.onShow()
  return page
}

function change(page, key, value) {
  page.changeChoice({ type: 'change', currentTarget: { dataset: { key } }, detail: { value } })
}

const answer = confirm => calls.modals.at(-1).success({ confirm })

beforeEach(() => {
  app.clearUserSession()
  storage.data.clear()
  for (const list of Object.values(calls)) list.length = 0
  config.enableUsageTracking = true
  onRequest = null
  response = { statusCode: 200, data: { success: true } }
  signIn()
})

test('访客可读说明，不能替后续账号授权或注销。按账号分别保存授权', async () => {
  app.clearUserSession()
  const page = show()
  assert.equal(page.data.loggedIn, false)
  assert.deepEqual(page.data.choices.map(item => item.key), ['camera', 'upload', 'cloud', 'tracking'])
  assert.ok(page.data.choices.every(item => item.detail && !item.enabled))
  assert.equal(await privacy.requestConsent('upload'), false)
  assert.equal(privacy.setConsent('tracking', true), false)
  await page.beginClosure()
  assert.equal(calls.modals.length, 0)
  signIn()
  page.onShow()
  change(page, 'tracking', true)
  assert.equal(privacy.hasConsent('tracking'), true)
  signIn(2)
  assert.equal(privacy.hasConsent('tracking'), false)
  change(page, 'camera', true)
  assert.equal(privacy.hasConsent('camera'), false)
  signIn()
  page.onShow()
  assert.equal(privacy.hasConsent('tracking'), true)
  change(page, 'tracking', false)
  assert.equal(privacy.hasConsent('tracking'), false)
  assert.deepEqual(calls.requests, [])
})

test('首次授权可拒绝，弹窗期间换号不会代为同意；已同意不再弹窗', async () => {
  const refused = privacy.requestConsent('cloud')
  answer(false)
  assert.equal(await refused, false)
  const pending = privacy.requestConsent('upload')
  signIn(2)
  answer(true)
  assert.equal(await pending, false)
  assert.equal(privacy.hasConsent('upload'), false)
  const accepted = privacy.requestConsent('upload')
  answer(true)
  assert.equal(await accepted, true)
  assert.equal(await privacy.requestConsent('upload'), true)
  assert.equal(calls.modals.length, 3)
  assert.equal(privacy.hasConsent('cloud'), false)
})

test('授权读取失败和撤回写入失败时禁止传输', t => {
  assert.equal(privacy.setConsent('tracking', true), true)
  const backup = { ...wx }
  t.after(() => {
    Object.assign(wx, backup)
    privacy.clearConsents()
  })
  const broken = () => { throw new Error('storage unavailable') }
  wx.getStorageSync = broken
  assert.equal(privacy.hasConsent('tracking'), false)
  wx.getStorageSync = backup.getStorageSync
  wx.removeStorageSync = wx.setStorageSync = broken
  assert.equal(privacy.setConsent('tracking', false), false)
  assert.equal(privacy.hasConsent('tracking'), false)
  assert.equal(privacy.setConsent('camera', true), false)
  assert.equal(privacy.hasConsent('camera'), false)
})

test('未同意实时纠正时不挂载相机、不申请相机权限、不连服务器，微信拒绝时也停用相机', async () => {
  let authorizations = 0
  let connections = 0
  wx.authorize = ({ fail }) => { authorizations++; fail() }
  wx.connectSocket = () => { connections++ }
  const page = show(realtime)
  assert.equal(page.data.cameraEnabled, false)
  await page.startTraining()
  page.leaveRealtime()
  assert.equal(authorizations, 0)
  assert.equal(connections, 0)
  assert.equal(privacy.hasConsent('camera'), false)
  page.enableCamera()
  assert.equal(page.data.cameraEnabled, true)
  await page.startTraining()
  assert.equal(authorizations, 1)
  assert.equal(connections, 0)
  assert.equal(page.data.cameraEnabled, false)
  assert.equal(page.data.cameraUnavailable, true)
  page.onHide()
  page.onShow()
  assert.equal(page.data.cameraEnabled, false)
})

test('同意相机不等于同意统计。撤回后停止传帧、关闭连接并忽略迟到画面', async t => {
  let open, frame
  let sent = 0, closed = 0, stopped = 0
  wx.authorize = ({ success }) => success()
  wx.connectSocket = () => ({
    onOpen(handler) { open = handler },
    onMessage() {}, onError() {}, onClose() {},
    send() { sent++ }, close() { closed++ }
  })
  wx.arrayBufferToBase64 = () => 'AA=='
  wx.createCameraContext = () => ({
    onCameraFrame(handler) {
      frame = () => handler({ data: new ArrayBuffer(4), width: 1, height: 1 })
      return { start() {}, stop() { stopped++ } }
    }
  })
  const page = show(realtime)
  t.after(() => page.onUnload())
  page.enableCamera()
  await page.startTraining()
  open()
  frame()
  assert.equal(sent, 1)
  const session = page.session
  page.onSocketMessage(session, { type: 'analysis_result', count: 1, pose_detected: true, score: 90 })
  privacy.setConsent('camera', false)
  session.lastSentAt -= 1000
  frame()
  frame()
  assert.equal(sent, 1)
  assert.equal(stopped, 1)
  assert.equal(closed, 1)
  assert.equal(page.data.cameraEnabled, false)
  assert.deepEqual(calls.requests, [])
})

test('统计默认关闭，开启后仍排除隐私页面，撤回立即停止训练事件', async () => {
  const payload = { eventType: 'training', eventName: 'training_saved', pagePath: 'pages/realtime/realtime', dedupe: false }
  assert.equal(await app.trackUsage(payload), false)
  privacy.setConsent('tracking', true)
  assert.equal(await app.trackPageView('pages/privacy/privacy?key=a'), false)
  assert.equal(await app.trackUsage(payload), true)
  privacy.setConsent('tracking', false)
  assert.equal(await app.trackUsage(payload), false)
  assert.equal(calls.requests.length, 1)
})

test('解除教练共享需确认，取消或流程中切换账号不发送请求', async () => {
  const page = show()
  let pending = page.stopSharing()
  answer(false)
  await pending
  pending = page.stopSharing()
  signIn(2)
  answer(true)
  await pending
  assert.equal(calls.requests.length, 0)
  page.onShow()
  pending = page.stopSharing()
  answer(true)
  await pending
  assert.equal(calls.requests.length, 1)
  assert.equal(calls.toasts.at(-1).title, '已停止共享')
  assert.equal(app.isLoggedIn(), true)
})

test('账号密码注销先确认再验证，取消、空密码、错误密码保留账号，成功清除本机设置并回首页', async () => {
  privacy.setConsent('cloud', true)
  const page = show()
  const submit = password => page.submitPassword({ type: 'submit', currentTarget: {}, detail: { value: { password } } })
  const begin = async confirm => {
    const pending = page.beginClosure()
    answer(confirm)
    await pending
  }
  await begin(false)
  assert.equal(page.data.showPassword, false)
  await begin(true)
  assert.equal(page.data.showPassword, true)
  await submit('')
  assert.equal(calls.requests.length, 0)
  response = { statusCode: 403, data: { detail: '密码错误' } }
  await submit('example-secret')
  assert.equal(page.data.showPassword, false)
  assert.equal(app.isLoggedIn(), true)
  assert.equal(privacy.hasConsent('cloud'), true)
  assert.doesNotMatch(JSON.stringify([page.data, Array.from(storage.data)]), /example-secret/)
  await begin(true)
  response = { statusCode: 200, data: { success: true, media_cleanup_pending: true } }
  await submit('example-secret')
  assert.deepEqual(calls.requests.at(-1).data, { password: 'example-secret', confirm: true })
  assert.doesNotMatch(calls.requests.at(-1).url, /example-secret/)
  assert.equal(app.isLoggedIn(), false)
  const last = calls.navigations.at(-1)
  assert.equal(last.opts.url, '/pages/index/index')
  last.opts.complete()
  assert.match(calls.modals.at(-1).content, /仍待/)
  signIn()
  assert.equal(privacy.hasConsent('cloud'), false)
})

test('管理员无法自助注销，微信账号需重新获取凭证。迟到的注销结果不能清除新用户', async () => {
  signIn(1, { role: 'admin' })
  const page = show()
  await page.beginClosure()
  assert.equal(calls.modals.length, 0)
  signIn(2, { login_type: 'wechat' })
  page.onShow()
  wx.login = ({ success }) => success({ code: 'mock-login-code' })
  onRequest = request => {
    signIn(3)
    privacy.setConsent('camera', true)
    request.success(response)
  }
  const pending = page.beginClosure()
  answer(true)
  await pending
  assert.equal(calls.requests.length, 1)
  assert.deepEqual(calls.requests[0].data, { code: 'mock-login-code', confirm: true })
  assert.equal(app.globalData.userId, 3)
  assert.equal(privacy.hasConsent('camera'), true)
  assert.deepEqual(calls.navigations, [])
})

test('从登录、注册或编辑资料页查阅说明，可直接返回保留表单', t => {
  const pages = getCurrentPages
  t.after(() => { global.getCurrentPages = pages })
  for (const route of ['pages/auth/auth', 'pages/login/login', 'pages/profile-edit/profile-edit']) {
    global.getCurrentPages = () => [{ route }, { route: 'pages/privacy/privacy' }]
    const page = show()
    assert.equal(page.data.fromAuth, route !== 'pages/profile-edit/profile-edit')
    assert.equal(page.data.fromProfileEdit, route === 'pages/profile-edit/profile-edit')
    page.returnToPrevious()
    assert.equal(calls.navigations.at(-1).type, 'navigateBack')
  }
})
