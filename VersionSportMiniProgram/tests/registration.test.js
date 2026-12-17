const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')

let user, stack, codeCount
const env = installWxStub({
  onRequest({ url, data, success }) {
    const ok = response => success({ statusCode: 200, data: response })
    switch (new URL(url).pathname) {
      case '/health':
        return ok({ wechat_login_ready: true })
      case '/auth/wechat_login':
        return ok({ success: false, code: 'WECHAT_ACCOUNT_NOT_REGISTERED', registration_required: true })
      case '/auth/account_register':
        if (data.username === '重名用户') {
          return success({ statusCode: 400, data: { success: false, message: 'Username already registered' } })
        }
        return ok({ success: true, token: 'test-token', user: { id: 7, username: data.username } })
      case '/auth/account_login':
      case '/auth/wechat_quick_login':
        user = { id: 7, username: data.username || data.account }
        return ok({ success: true, token: 'test-token', user })
      case '/user/profile/update':
        user = { ...user, ...data }
        return ok({ success: true, user })
      case '/user/profile':
        return ok({ success: true, user })
      default:
        throw new Error('意外请求 ' + url)
    }
  }
})
env.wx.login = ({ success }) => success({ code: 'one-use-code-' + (++codeCount) })
const { captured } = installMiniProgramRuntime()
const { authIntent } = require('../utils/auth-return.js')
require('../app.js')
const app = captured.apps[0]
global.getApp = () => app
global.getCurrentPages = () => stack
app.onLaunch()

beforeEach(() => {
  app.clearUserSession()
  for (const calls of Object.values(env.calls)) calls.length = 0
  stack = [{ route: 'pages/index/index' }]
  codeCount = 0
})

function page(name) {
  const route = 'pages/' + name + '/' + name
  const file = require.resolve('../' + route + '.js')
  delete require.cache[file]
  require(file)
  const instance = { ...captured.pages.at(-1), route, setData(patch) { Object.assign(this.data, patch) } }
  stack.push(instance)
  return instance
}

function input(field, value) {
  return { currentTarget: { dataset: { field } }, detail: { value } }
}

async function edit(fields = {}) {
  user = { id: 7, username: '运动用户', ...fields }
  app.applyUserSession(user, { token: 'test-token' })
  const profile = page('profile-edit')
  await profile.onLoad()
  return profile
}

test('首次微信登录先确认昵称，使用新 code 注册后继续记录饮食', async () => {
  const login = page('login')
  login.onLoad({ returnTo: 'meal' })
  login.setData({ activeMode: 'wechat' })
  await login.onWechatLogin()
  assert.equal(app.isLoggedIn(), false)
  assert.deepEqual(env.calls.navigations.at(-1), {
    type: 'redirectTo', opts: { url: '/pages/auth/auth?mode=wechat&returnTo=meal' }
  })
  stack.pop()
  const form = page('auth')
  form.onLoad({ mode: 'wechat', returnTo: 'meal' })
  assert.match(form.data.username, /^运动伙伴/)
  assert.equal(form.data.expanded, false)
  await form.onRegisterSubmit()
  assert.deepEqual(env.calls.requests.at(-1).data, { username: form.data.username, code: 'one-use-code-2' })
  assert.equal(app.isLoggedIn(), true)
  assert.deepEqual(env.calls.navigations.at(-1), { type: 'redirectTo', opts: { url: '/pages/energy/meal' } })
})

test('账号注册不提交默认身体资料和已取消的可选信息，原登录页一同退出', async () => {
  page('login').onLoad()
  const form = page('auth')
  form.onLoad({ mode: 'account' })
  form.onFieldInput(input('username', '用户甲'))
  await form.onRegisterSubmit()
  assert.equal(env.calls.requests.length, 0)
  form.onFieldInput(input('password', 'password'))
  form.onFieldInput(input('confirmPassword', 'password'))
  form.toggleOptions()
  form.onFieldInput(input('phone', '13800000000'))
  form.applySelectedAvatar('wxfile://tmp/sample.jpg')
  form.toggleOptions()
  await form.onRegisterSubmit()
  assert.deepEqual(env.calls.requests.at(-1).data, { username: '用户甲', password: 'password' })
  assert.equal(env.calls.uploads.length, 0)
  assert.deepEqual(env.calls.navigations.at(-1), { type: 'navigateBack', opts: { delta: 2 } })
})

test('注册遇到用户名重复后，切回登录时保留原来的任务', async () => {
  const form = page('auth')
  form.onLoad({ mode: 'account', returnTo: 'plan' })
  form.setData({ username: '重名用户', password: 'password', confirmPassword: 'password' })
  await form.onRegisterSubmit()
  assert.match(env.calls.toasts.at(-1).title, /用户名已被使用/)
  assert.equal(app.isLoggedIn(), false)
  assert.equal(env.calls.navigations.length, 0)
  form.goLogin()
  assert.deepEqual(env.calls.navigations.at(-1), { type: 'redirectTo', opts: { url: '/pages/login/login?returnTo=plan' } })
})

test('退出登录页后，延迟的成功响应不改变账号或导航', async () => {
  const login = page('login')
  login.onLoad({ returnTo: 'coach' })
  login.setData({ account: '用户乙', password: 'password' })
  const pending = login.onAccountLogin()
  login.onUnload()
  await pending
  assert.equal(app.isLoggedIn(), false)
  assert.equal(env.calls.navigations.length, 0)
})

test('仅允许白名单内的登录后目的页，未知入口不能传递到注册流程', async () => {
  for (const key of ['constructor', 'toString', '__proto__', '/pages/admin/admin', 'meal?x=1', ['meal']]) {
    assert.equal(authIntent(key), '')
  }
  const login = page('login')
  login.onLoad({ returnTo: 'constructor' })
  login.goRegister()
  assert.equal(env.calls.navigations.at(-1).opts.url, '/pages/auth/auth?mode=account')
  login.setData({ account: '用户乙', password: 'password' })
  await login.onAccountLogin()
  assert.equal(env.calls.navigations.at(-1).type, 'navigateBack')
})

test('账号登录后恢复计划、教练、历史、体重、资料和运动入口', async () => {
  for (const [key, target] of Object.entries({
    coach: '/pages/coach/coach', history: '/pages/history/history',
    plan: '/pages/training-plan/training-plan?tab=plans',
    weight: '/pages/profile-edit/profile-edit', profileEdit: '/pages/profile-edit/profile-edit',
    exercise: '/pages/exercise/exercise'
  })) {
    const login = page('login')
    login.onLoad({ returnTo: key })
    login.setData({ account: '用户乙', password: 'password' })
    await login.onAccountLogin()
    assert.deepEqual(env.calls.navigations.at(-1), { type: 'redirectTo', opts: { url: target } })
    stack.pop()
    app.clearUserSession()
  }
})

test('空的身体数据保持为空，只保存用户修改的字段', async () => {
  const profile = await edit()
  for (const field of ['gender', 'ageValue', 'weightValue', 'heightValue']) assert.equal(profile.data[field], '')
  profile.onUsernameInput({ detail: { value: '新昵称' } })
  await profile.saveProfile()
  assert.deepEqual(env.calls.requests.at(-1).data, { username: '新昵称' })
  profile.onUnload()
})

test('旧资料的非默认值和小数体重在其他字段变更时不会被覆盖', async () => {
  const profile = await edit({ weight_kg: 159.9, age: 82, height_cm: 221, gender: '保密', role: 'coach', expertise: '体能'.repeat(80) })
  assert.equal(profile.data.weightValue, '159.9')
  assert.equal(profile.data.gender, '保密')
  assert.equal(profile.data.ageValue, '82')
  assert.equal(profile.data.heightValue, '221')
  assert.equal(profile.data.expertise.length, 160)
  profile.onUsernameInput({ detail: { value: '新昵称' } })
  await profile.saveProfile()
  assert.deepEqual(env.calls.requests.at(-1).data, { username: '新昵称' })
  profile.onUnload()
})

test('体重支持 0.1 kg 和上下限，允许用户明确清空已有值', async () => {
  for (const value of ['20', '21.1', '153.8', '300', '']) {
    const profile = await edit({ weight_kg: 99.2 })
    profile.onBodyInput(input('weightValue', value))
    await profile.saveProfile()
    const weight = value === '' ? null : Number(value)
    assert.deepEqual(env.calls.requests.at(-1).data, { weight_kg: weight })
    assert.equal(app.globalData.userInfo.weight_kg, weight)
    profile.onUnload()
  }
})

test('非法输入不会被静默截断或作为清空请求发送', async () => {
  const profile = await edit({ weight_kg: 58.7 })
  for (const value of ['19.9', '300.1', '66.21', '0', '-1', '1e2', '60.']) {
    profile.onBodyInput(input('weightValue', value))
    await profile.saveProfile()
    assert.equal(env.calls.requests.length, 1)
    assert.match(env.calls.toasts.at(-1).title, /体重/)
  }
  assert.equal(app.globalData.userInfo.weight_kg, 58.7)
})

test('清空性别、身高、年龄时显式发送 null，不影响未改的体重', async () => {
  const profile = await edit({ gender: '其他', height_cm: 160, age: 31, weight_kg: 56.4 })
  profile.onGenderChange({ detail: { value: '0' } })
  profile.onBodyInput(input('ageValue', ''))
  profile.onBodyInput(input('heightValue', ''))
  await profile.saveProfile()
  assert.deepEqual(env.calls.requests.at(-1).data, { age: null, height_cm: null, gender: null })
  profile.onUnload()
})
