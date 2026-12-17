const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')

const { calls, storage } = installWxStub()
const { captured, appStub } = installMiniProgramRuntime()
const session = require('../core/session.js')
const { createNetworkError } = require('../core/http.js')
const config = require('../utils/config.js')
config.debugNetwork = false
require('../pages/login/login.js')

const phone = '13800000000'
const code = '003421'
const password = 'sample-secret'
const realNow = Date.now
let login, now, sessions

beforeEach(() => {
  now = realNow()
  Date.now = () => now
  sessions = 0
  appStub.startUserSession = () => { sessions++; return true }
  session.set({ id: 1, username: '原会话' }, { token: 'previous-token' })
  for (const list of Object.values(calls)) list.length = 0
  login = {
    ...captured.pages[0],
    data: structuredClone(captured.pages[0].data),
    setData(values) { Object.assign(this.data, values) }
  }
  login.onLoad({ returnTo: 'coach', reason: 'expired' })
  login.setData({ account: phone, password: 'old-password', activeMode: 'account' })
  login.openReset()
})

afterEach(() => {
  login.onUnload()
  Date.now = realNow
})

function edit(field, value) {
  login.onResetInput({ currentTarget: { dataset: { field } }, detail: { value } })
}

function fill() {
  edit('resetCode', code)
  edit('newPassword', password)
  edit('repeatPassword', password)
}

function respond(statusCode, data) {
  calls.requests.at(-1).success({ statusCode, data })
}

test('验证码与密码仅通过匿名 POST 请求体发送，重置后清空表单，手动登录后恢复原任务', async () => {
  assert.equal(login.data.resetPhone, phone)
  assert.equal(login.data.password, '')
  const pending = login.sendResetCode()
  await login.sendResetCode()
  edit('resetPhone', '13900000000')
  assert.equal(login.data.resetPhone, phone)
  assert.equal(calls.requests.length, 1)
  const [send] = calls.requests
  assert.equal(send.url, config.API_BASE + '/auth/password-reset/send')
  assert.equal(send.method, 'POST')
  assert.equal(send.header.Authorization, undefined)
  assert.deepEqual(send.data, { phone })
  respond(200, { success: true, message: '不应直接显示', retry_after: 60, expires_in: 300 })
  await pending
  assert.match(login.data.resetNotice, /若.*5 分钟/)
  assert.doesNotMatch(login.data.resetNotice, /不应直接显示/)
  fill()
  const confirming = login.submitReset()
  await login.submitReset()
  login.goBack()
  assert.equal(login.data.resetting, true)
  assert.equal(calls.requests.length, 2)
  const confirm = calls.requests[1]
  assert.equal(confirm.url, config.API_BASE + '/auth/password-reset/confirm')
  assert.equal(confirm.method, 'POST')
  assert.equal(confirm.header.Authorization, undefined)
  assert.deepEqual(confirm.data, { phone, code, new_password: password })
  respond(200, { success: true })
  await confirming
  assert.equal(sessions, 0)
  assert.equal(login.data.resetting, false)
  assert.equal(login.data.activeMode, 'account')
  assert.equal(login.data.sessionExpired, false)
  assert.equal(calls.navigations.length, 0)
  for (const field of ['resetPhone', 'resetCode', 'newPassword', 'repeatPassword', 'account', 'password']) {
    assert.equal(login.data[field], '')
  }
  const persisted = JSON.stringify([...storage.data])
  for (const secret of [phone, code, password]) assert.equal(persisted.includes(secret), false)
  login.setData({ account: phone, password })
  const signIn = login.onAccountLogin()
  respond(200, { success: true })
  await signIn
  assert.equal(sessions, 1)
  assert.equal(calls.navigations.at(-1).opts.url, '/pages/coach/coach')
})

test('切后台与返回重进均按时间戳恢复冷却，切换手机号后清除旧验证码和新密码', async () => {
  const first = login.sendResetCode()
  respond(200, { success: true, retry_after: 60 })
  await first
  assert.equal(login.data.remaining, 60)
  login.onHide()
  now += 21000
  login.onShow()
  assert.equal(login.data.remaining, 39)
  fill()
  edit('resetPhone', '13900000000')
  for (const field of ['resetCode', 'newPassword', 'repeatPassword', 'resetNotice']) assert.equal(login.data[field], '')
  login.goBack()
  assert.equal(login.data.resetting, false)
  login.openReset()
  assert.equal(login.data.remaining, 39)
  await login.sendResetCode()
  assert.equal(calls.requests.length, 1)
  now += 39000
  login.onShow()
  assert.equal(login.data.remaining, 0)
  const next = login.sendResetCode()
  assert.equal(calls.requests.length, 2)
  respond(429, { detail: { code: 'SMS_RATE_LIMIT', retry_after: 21 } })
  await next
  assert.equal(login.data.remaining, 21)
  assert.match(login.data.resetError, /频繁/)
})

test('手机号、六位验证码、新密码长度及确认值不符合要求时不请求服务端', async () => {
  for (const invalid of ['', '12345678901', '+8613800000000', '1380000000x']) {
    edit('resetPhone', invalid)
    await login.sendResetCode()
    assert.match(login.data.resetError, /手机号/)
  }
  edit('resetPhone', phone)
  fill()
  for (const invalid of ['12345', '1234567', '01234x']) {
    edit('resetCode', invalid)
    await login.submitReset()
    assert.match(login.data.resetError, /验证码/)
  }
  edit('resetCode', code)
  for (const invalid of ['short', '       ', 'a'.repeat(33)]) {
    edit('newPassword', invalid)
    edit('repeatPassword', invalid)
    await login.submitReset()
    assert.match(login.data.resetError, /新密码/)
  }
  edit('newPassword', password)
  await login.submitReset()
  assert.match(login.data.resetError, /不一致/)
  assert.equal(calls.requests.length, 0)
})

test('短信未开通、错误验证码和意外响应均不泄露账号存在性，也不创建会话', async () => {
  const send = login.sendResetCode()
  respond(503, { detail: { code: 'SMS_UNAVAILABLE', message: '提供商内部错误' } })
  await send
  assert.match(login.data.resetError, /短信服务暂不可用/)
  assert.equal(login.data.remaining, 0)
  for (const [status, data] of [
    [400, { detail: { code: 'SMS_INVALID_CODE', message: '号码未注册' } }],
    [404, { message: '号码未注册' }],
    [200, { success: false, message: '号码未注册' }]
  ]) {
    fill()
    const pending = login.submitReset()
    respond(status, data)
    await pending
    if (status === 400) assert.equal(login.data.resetCode, '')
    assert.ok(login.data.resetError)
    assert.doesNotMatch(login.data.resetError, /未注册|提供商/)
    assert.equal(login.data.resetting, true)
    assert.equal(login.data.submitting, false)
  }
  assert.equal(sessions, 0)
  assert.equal(calls.navigations.length, 0)
})

test('短信请求遭微信域名限制时保留诊断，页面关闭后忽略迟到的成功确认', async () => {
  const send = login.sendResetCode()
  const err = { errMsg: 'request:fail url not in domain list' }
  calls.requests[0].fail(err)
  await send
  assert.equal(calls.modals[0].content, createNetworkError(err, calls.requests[0].url).message)
  assert.equal(login.data.sending, false)
  fill()
  const pending = login.submitReset()
  login.onUnload()
  login.setData = () => { throw new Error('不应更新已卸载页面') }
  respond(200, { success: true })
  await pending
  assert.equal(sessions, 0)
  assert.equal(calls.toasts.length, 0)
  assert.equal(calls.navigations.length, 0)
})
