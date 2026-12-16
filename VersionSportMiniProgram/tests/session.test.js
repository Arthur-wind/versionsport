const { installWxStub, createMemoryStorage } = require('./helpers/wx-env.js')

installWxStub()

const test = require('node:test')
const assert = require('node:assert/strict')
const session = require('../core/session.js')
const { createSessionStore } = session
const http = require('../core/http.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')

const API_BASE = 'http://127.0.0.1:8001'
const SESSION_KEY = 'versionsportSession'

function newStore(storage, apiBase = API_BASE) {
  return createSessionStore({ storage, apiBase })
}

test('set 规范化用户并持久化会话', () => {
  const storage = createMemoryStorage()
  const store = newStore(storage)

  const user = store.set({ id: '12', username: '小明', avatar_url: '/uploads/a.png' }, { token: 'token-1' })

  assert.equal(user.id, 12)
  assert.equal(user.username, '小明')
  assert.equal(user.avatarUrl, `${API_BASE}/uploads/a.png`)
  assert.equal(store.isLoggedIn(), true)
  assert.equal(store.getToken(), 'token-1')
  assert.equal(store.getUserId(), 12)
  assert.equal(storage.get(SESSION_KEY).apiBase, API_BASE)
  assert.equal(storage.get(SESSION_KEY).token, 'token-1')
  assert.equal(storage.get(SESSION_KEY).user.id, 12)
})

test('同一用户未传 token 时沿用旧 token，切换到其他用户必须提供 token', () => {
  const storage = createMemoryStorage()
  const store = newStore(storage)
  store.set({ id: 12, username: '小明' }, { token: 'token-1' })

  const updated = store.set({ id: 12, weight_kg: 60 })

  assert.equal(store.getToken(), 'token-1')
  assert.equal(updated.username, '小明')
  assert.equal(updated.weight_kg, 60)
  assert.equal(store.set({ id: 13, username: '其他用户' }), null)
  assert.equal(store.getUserId(), 12)
})

test('从存储恢复会话', () => {
  const storage = createMemoryStorage()
  newStore(storage).set({ id: 5, username: '恢复用户' }, { token: 'token-restore' })

  const restored = newStore(storage)

  assert.equal(restored.restore().id, 5)
  assert.equal(restored.getToken(), 'token-restore')
  assert.equal(restored.isLoggedIn(), true)
})

test('接口地址不一致或存储数据无效时清除会话', () => {
  const storage = createMemoryStorage()
  newStore(storage).set({ id: 5 }, { token: 'token-1' })

  const otherBase = newStore(storage, 'https://other.example.com')
  assert.equal(otherBase.restore(), null)
  assert.equal(storage.get(SESSION_KEY), '')

  storage.set(SESSION_KEY, { apiBase: API_BASE, token: '', user: { id: 5 } })
  const invalid = newStore(storage)
  assert.equal(invalid.restore(), null)
  assert.equal(storage.get(SESSION_KEY), '')
})

test('无效用户不会写入存储，clear 会清空状态与存储', () => {
  const storage = createMemoryStorage()
  const store = newStore(storage)

  assert.equal(store.set({ id: 0 }, { token: 'token-1' }), null)
  assert.equal(store.set({ id: 5 }, { token: '' }), null)
  assert.equal(storage.get(SESSION_KEY), '')
  assert.equal(store.isLoggedIn(), false)

  store.set({ id: 5 }, { token: 'token-2' })
  store.clear()
  assert.equal(store.getToken(), '')
  assert.equal(store.getUser(), null)
  assert.equal(store.isLoggedIn(), false)
  assert.equal(storage.get(SESSION_KEY), '')
})

function storageFailure() {
  throw new Error('storage unavailable')
}

test('读取异常时本次启动保持未登录，恢复读取后仍可从原缓存启动', () => {
  const storage = createMemoryStorage()
  newStore(storage).set({ id: 7 }, { token: 'saved' })
  const store = newStore({ ...storage, get: storageFailure })
  assert.equal(store.restore(), null)
  assert.equal(store.isLoggedIn(), false)
  assert.equal(newStore(storage).restore().id, 7)
})

const { captured } = installMiniProgramRuntime()
require('../app.js')

function launchApp() {
  const env = installWxStub()
  session.clear()
  const definition = captured.apps[0]
  const app = { ...definition, globalData: { ...definition.globalData } }
  global.getApp = () => app
  app.onLaunch()
  return { env, app }
}

function assertSession(app, id, token) {
  assert.equal(http.getSessionToken(), token)
  assert.equal(session.getUserId(), id)
  assert.equal(app.isLoggedIn(), !!token)
  assert.equal(app.globalData.sessionToken, token)
  assert.equal(app.globalData.userId, id)
  assert.equal(app.globalData.isLoggedIn, !!token)
  assert.equal(app.globalData.userInfo, session.getUser())
  assert.equal(app.globalData.avatarUrl, id ? session.getUser().avatarUrl : app.globalData.defaultAvatar)
}

test('登录与切换账号写入失败不改变原会话、镜像和请求凭证', () => {
  const { app, env } = launchApp()
  const login = { success: true, user: { id: 3 }, token: 'first' }
  const save = env.wx.setStorageSync
  env.wx.setStorageSync = storageFailure
  assert.throws(() => app.startUserSession(login), /登录信息/)
  assertSession(app, 0, '')
  env.wx.setStorageSync = save
  app.startUserSession(login)
  env.wx.setStorageSync = storageFailure
  assert.throws(() => app.startUserSession({ success: true, user: { id: 4 }, token: 'next' }), /登录信息/)
  assertSession(app, 3, 'first')
  assert.equal(newStore(env.storage).getToken(), 'first')
})

test('同一会话的资料更新在缓存写入失败时仍同步，缺省头像字段保留原头像', async () => {
  const { app, env } = launchApp()
  app.startUserSession({ success: true, user: { id: 3, avatar_url: '/a.png' }, token: 'first' })
  const pending = app.loadUserProfile()
  env.wx.setStorageSync = storageFailure
  const updated = app.applyUserSession({ id: 3, username: '新昵称' })
  env.calls.requests[0].success({ statusCode: 200, data: { user: { id: 3, username: '旧昵称' } } })
  assert.equal(await pending, updated)
  assertSession(app, 3, 'first')
  assert.equal(app.globalData.userInfo.username, '新昵称')
  assert.equal(app.globalData.avatarUrl, API_BASE + '/a.png')
  assert.equal(app.applyUserSession({ id: 3, avatar_url: '' }).avatarUrl, app.globalData.defaultAvatar)
})

test('切换账号后忽略旧资料和旧 401，当前上传的 401 在删除失败时仍清除登录并跳转', async () => {
  const { app, env } = launchApp()
  app.startUserSession({ success: true, user: { id: 3 }, token: 'first' })
  const profile = app.loadUserProfile()
  const old = http.request('/old')
  app.coachConversation = { userId: 3 }
  app.startUserSession({ success: true, user: { id: 4 }, token: 'next' })
  env.calls.requests[0].success({ statusCode: 200, data: { user: { id: 3 } } })
  env.calls.requests[1].success({ statusCode: 401 })
  assert.equal(await profile, null)
  await assert.rejects(old, { statusCode: 401 })
  assertSession(app, 4, 'next')
  assert.equal(app.coachConversation, null)
  assert.equal(env.calls.navigations.length, 0)

  env.wx.removeStorageSync = storageFailure
  const upload = http.uploadFile('/upload', 'test.jpg')
  env.calls.uploads[0].success({ statusCode: 401, data: 'not JSON' })
  await assert.rejects(upload, { statusCode: 401 })
  assertSession(app, 0, '')
  assert.equal(newStore(env.storage).restore(), null)
  assert.equal(env.calls.navigations.length, 1)
  assert.equal(env.calls.navigations[0].opts.url, '/pages/login/login?reason=expired')
})

test('无法清理缓存时并发 401 只跳转一次，完成后提示本机登录缓存可能残留', async () => {
  const { app, env } = launchApp()
  app.startUserSession({ success: true, user: { id: 3 }, token: 'first' })
  env.wx.removeStorageSync = env.wx.setStorageSync = storageFailure
  const pending = [http.request('/one'), http.request('/two')]
  env.calls.requests.forEach((request) => request.success({ statusCode: 401 }))
  await Promise.all(pending.map((request) => assert.rejects(request, { statusCode: 401 })))
  assertSession(app, 0, '')
  assert.equal(env.calls.navigations.length, 1)
  const { type, opts } = env.calls.navigations[0]
  assert.equal(type, 'reLaunch')
  opts.complete()
  assert.equal(env.calls.modals.length, 1)
  assert.match(env.calls.modals[0].title, /缓存未清除/)
})

test('无法删除或覆盖本地缓存也要清空内存，退出请求仍携带原令牌', async () => {
  const { app, env } = launchApp()
  app.startUserSession({ success: true, user: { id: 3 }, token: 'first' })
  env.wx.removeStorageSync = env.wx.setStorageSync = storageFailure
  const pending = app.logout()
  assertSession(app, 0, '')
  assert.equal(env.calls.requests[0].header.Authorization, 'Bearer first')
  env.calls.requests[0].success({ statusCode: 200, data: { success: true } })
  assert.equal(await pending, true)
  assert.equal(env.calls.modals.length, 1)
})
