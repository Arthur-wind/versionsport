const { installWxStub, createMemoryStorage } = require('./helpers/wx-env.js')

installWxStub()

const test = require('node:test')
const assert = require('node:assert/strict')
const { createSessionStore } = require('../core/session.js')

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
