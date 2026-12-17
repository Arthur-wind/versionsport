const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')

const { wx, calls, storage } = installWxStub({
  onRequest(request) {
    const route = new URL(request.url).pathname
    if (route === '/user/profile' || route === '/user/profile/update') {
      request.success({ statusCode: 200, data: { success: true, user: { ...session.getUser(), ...request.data } } })
    }
  }
})
const { captured } = installMiniProgramRuntime()
const session = require('../core/session.js')
require('../app.js')
const app = captured.apps[0]
global.getApp = () => app
app.onLaunch()
require('../pages/profile-edit/profile-edit.js')
const definition = captured.pages[0]

const phone = '13800000000'
const other = '13900000000'
const password = 'private-password'
const code = '001234'
const realNow = Date.now
let page, now

beforeEach(() => {
  app.clearUserSession()
  storage.data.clear()
  for (const list of Object.values(calls)) list.length = 0
  now = realNow()
  Date.now = () => now
  page = {
    ...definition, data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch) }
  }
  wx.login = ({ success }) => success({ code: 'fresh-wechat-code' })
})

afterEach(() => {
  page.onUnload()
  Date.now = realNow
})

async function load(fields = {}) {
  app.applyUserSession({
    id: 7, login_type: 'account', role: 'normal', username: '运动用户',
    phone, phone_verified: false, ...fields
  }, { token: 'current-token' })
  await page.onLoad()
  page.onShow()
  calls.requests.length = 0
}

const change = value => page.onPhoneInput({ detail: { value } })
const submit = (value = { password, code }) => page.submitPhone({ detail: { value } })
const reply = (data, statusCode = 200) => calls.requests.at(-1).success({ statusCode, data })

async function send() {
  const pending = page.requestPhoneCode()
  reply({ success: true, retry_after: 60, expires_in: 300 })
  await pending
}

function checkPost(path, data) {
  const request = calls.requests.at(-1)
  assert.equal(new URL(request.url).pathname, '/user/recovery-phone/' + path)
  assert.equal(new URL(request.url).search, '')
  assert.equal(request.method, 'POST')
  assert.equal(request.header.Authorization, 'Bearer current-token')
  assert.deepEqual(request.data, data)
}

test('验证旧资料号码仅提交手机号及凭证，不提交其他未保存字段，之后保存不再重复写号码', async () => {
  await load()
  page.onUsernameInput({ detail: { value: '未保存昵称' } })
  await send()
  checkPost('send', { phone })
  assert.equal(page.data.phoneMode, 'bind')
  const pending = submit()
  await submit()
  await page.saveProfile()
  change(other)
  assert.equal(calls.requests.length, 2)
  checkPost('confirm', { phone, code, password })
  reply({ success: true, phone, phone_verified: true })
  await pending
  assert.equal(page.data.phoneVerified, true)
  assert.equal(page.data.phoneMode, '')
  assert.equal(page.data.username, '未保存昵称')
  assert.equal(page.initialForm.phone, phone)
  assert.equal(session.getUser().username, '运动用户')
  assert.equal(app.globalData.userInfo.phone_verified, true)
  const saved = JSON.stringify([page.data, ...storage.data])
  assert.equal(saved.includes(password), false)
  assert.equal(saved.includes(code), false)
  await page.saveProfile()
  assert.deepEqual(calls.requests.at(-1).data, { username: '未保存昵称' })
})

test('账号密码用户换号必须验证新号码，普通保存不能覆盖或清空已验证号码', async () => {
  await load({ phone_verified: true })
  for (const value of [other, '']) {
    change(value)
    await page.saveProfile()
    assert.match(calls.toasts.at(-1).title, /验证/)
    assert.equal(calls.requests.length, 0)
    page.cancelPhone()
    assert.equal(page.data.phone, phone)
  }
  change(other)
  await send()
  checkPost('send', { phone: other })
  const pending = submit()
  checkPost('confirm', { phone: other, password, code })
  reply({ success: true, phone: other, phone_verified: true })
  await pending
  assert.equal(page.initialForm.phone, other)
  assert.equal(page.data.phoneChanged, false)
  assert.equal(session.getUser().phone, other)
})

test('未验证的手机号可以只作资料保存，管理员不展示或调用短信验证', async () => {
  await load({ phone: '' })
  change(other)
  await page.saveProfile()
  assert.deepEqual(calls.requests[0].data, { phone: other })
  assert.equal(session.getUser().phone_verified, false)
  page.onUnload()
  await load({ role: 'admin' })
  assert.equal(page.data.phoneEnabled, false)
  await page.requestPhoneCode()
  page.beginUnbind()
  assert.equal(page.data.phoneMode, '')
  assert.equal(calls.requests.length, 0)
})

test('解绑需明确确认原账号身份，取消不提交，错误密码不清除号码', async () => {
  await load({ phone_verified: true })
  page.beginUnbind()
  assert.equal(page.data.phoneMode, 'unbind')
  page.cancelPhone()
  await submit()
  assert.equal(calls.requests.length, 0)
  page.beginUnbind()
  await submit({})
  assert.match(page.data.phoneError, /密码/)
  const denied = submit()
  checkPost('confirm', { phone: '', password })
  reply({ detail: { code: 'IDENTITY_FAILED', message: '内部错误信息' } }, 403)
  await denied
  assert.match(page.data.phoneError, /登录密码错误/)
  assert.equal(session.getUser().phone, phone)
  const pending = submit({ password })
  reply({ success: true, phone: '', phone_verified: false })
  await pending
  assert.equal(page.initialForm.phone, '')
  assert.equal(page.data.phoneVerified, false)
  assert.equal(session.getUser().phone, '')
})

test('微信用户绑定、解绑都重新获取身份凭证，解绑无需短信或密码', async () => {
  await load({ login_type: 'wechat' })
  let count = 0
  wx.login = ({ success }) => success({ code: 'wechat-' + ++count })
  await send()
  const bind = submit({ code })
  await Promise.resolve()
  checkPost('confirm', { phone, code, wechat_code: 'wechat-1' })
  reply({ success: true, phone, phone_verified: true })
  await bind
  page.beginUnbind()
  const unbind = submit({})
  await Promise.resolve()
  checkPost('confirm', { phone: '', wechat_code: 'wechat-2' })
  reply({ success: true, phone: '', phone_verified: false })
  await unbind
  assert.equal(session.getUser().phone_verified, false)
})

test('发送及确认拦截错误号码、非法验证码和重复点击，倒计时按实际时间恢复', async () => {
  await load()
  change('12345678901')
  await page.requestPhoneCode()
  assert.match(page.data.phoneError, /手机号/)
  change(other)
  const pending = page.requestPhoneCode()
  await page.requestPhoneCode()
  assert.equal(calls.requests.length, 1)
  reply({ success: true, retry_after: 60 })
  await pending
  page.onHide()
  now += 23000
  page.onShow()
  assert.equal(page.data.phoneRemaining, 37)
  page.cancelPhone()
  await page.requestPhoneCode()
  await submit({ code: '123', password })
  assert.match(page.data.phoneError, /验证码/)
  assert.equal(calls.requests.length, 1)
  const wrong = submit()
  reply({ detail: { code: 'SMS_INVALID_CODE' } }, 400)
  await wrong
  assert.match(page.data.phoneError, /无效/)
  assert.equal(session.getUser().phone_verified, false)
  now += 37000
  page.onShow()
  const limited = page.requestPhoneCode()
  reply({ detail: { code: 'SMS_RATE_LIMIT', retry_after: 10 } }, 429)
  await limited
  assert.equal(page.data.phoneRemaining, 10)
  assert.match(page.data.phoneError, /频繁/)
})

test('号码占用、服务不可用或缺失已验证标记时都不更新账号', async () => {
  await load()
  for (const [status, error, hint] of [[409, 'PHONE_IN_USE', /其他账号/], [503, 'SMS_UNAVAILABLE', /暂不可用/]]) {
    const pending = page.requestPhoneCode()
    reply({ detail: { code: error } }, status)
    await pending
    assert.match(page.data.phoneError, hint)
  }
  await send()
  const partial = submit()
  reply({ success: true, phone })
  await partial
  assert.equal(session.getUser().phone_verified, false)
  assert.ok(page.data.phoneError)
})

test('微信身份确认中换号时禁止跨账号提交，离开页面后忽略迟到的绑定结果', async () => {
  await load({ login_type: 'wechat' })
  await send()
  const pending = submit()
  app.applyUserSession({ id: 9, username: '新用户' }, { token: 'other-token' })
  await pending
  assert.equal(calls.requests.length, 1)
  page.onUnload()
  await load({ login_type: 'account' })
  page.setData({ phoneMode: 'bind', phoneAction: '' })
  const late = submit()
  page.onUnload()
  reply({ success: true, phone, phone_verified: true })
  await late
  assert.equal(session.getUser().phone_verified, false)
  assert.equal(calls.toasts.length, 0)
})
