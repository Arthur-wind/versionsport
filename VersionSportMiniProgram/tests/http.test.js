const { installWxStub } = require('./helpers/wx-env.js')

const env = installWxStub()
const config = require('../utils/config.js')
config.debugNetwork = false

const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const http = require('../core/http.js')
const session = require('../core/session.js')

const API_BASE = 'http://127.0.0.1:8001'

beforeEach(() => {
  session.clear()
  http.setUnauthorizedHandler(null)
})

afterEach(() => {
  http.setUnauthorizedHandler(null)
})

test('buildQuery 过滤空值并编码参数', () => {
  assert.equal(
    http.buildQuery({ a: 1, b: '', c: null, d: undefined, e: 'x y', f: 0, g: false }),
    '?a=1&e=x%20y&f=0&g=false'
  )
  assert.equal(http.buildQuery({}), '')
})

test('网络错误按微信 errMsg 分类', () => {
  let error = http.createNetworkError({ errMsg: 'request:fail url not in domain list' }, 'http://x')
  assert.equal(error.code, 'INVALID_DOMAIN')
  assert.equal(error.requestUrl, 'http://x')

  error = http.createNetworkError({ errMsg: 'request:fail ssl hand shake error' }, 'http://x')
  assert.equal(error.code, 'TLS_ERROR')

  error = http.createNetworkError({ errMsg: 'request:fail timeout' }, 'http://x')
  assert.equal(error.code, 'NETWORK_TIMEOUT')
  assert.match(error.message, /超时/)

  error = http.createNetworkError({ errMsg: 'request:fail connect ECONNREFUSED' }, 'http://x')
  assert.equal(error.code, 'NETWORK_UNREACHABLE')

  error = http.createNetworkError({ errMsg: 'request:fail something else' }, 'http://x')
  assert.equal(error.code, 'NETWORK_ERROR')
})

test('request 携带会话 token 并解析成功响应', async () => {
  session.set({ id: 3 }, { token: 't-1' })
  let captured
  env.wx.request = (opts) => {
    captured = opts
    opts.success({ statusCode: 200, data: { success: true, echo: opts.data } })
  }

  const result = await http.request('/ping', { method: 'POST', data: { q: 1 } })

  assert.deepEqual(result, { success: true, echo: { q: 1 } })
  assert.equal(captured.url, `${API_BASE}/ping`)
  assert.equal(captured.method, 'POST')
  assert.equal(captured.header['content-type'], 'application/json')
  assert.equal(captured.header.Authorization, 'Bearer t-1')
  assert.equal(captured.timeout, config.requestTimeout)
})

test('authenticated: false 的请求不携带 token', async () => {
  session.set({ id: 3 }, { token: 't-1' })
  let captured
  env.wx.request = (opts) => {
    captured = opts
    opts.success({ statusCode: 200, data: { ok: true } })
  }

  await http.request('/health', { authenticated: false })

  assert.equal(captured.header.Authorization, undefined)
})

test('401 会回调失效处理器并保留服务端错误信息', async () => {
  session.set({ id: 3 }, { token: 't-1' })
  const expiredTokens = []
  http.setUnauthorizedHandler((token) => expiredTokens.push(token))
  env.wx.request = (opts) => {
    opts.success({
      statusCode: 401,
      data: { detail: { code: 'SESSION_EXPIRED', message: '登录已过期' } }
    })
  }

  await assert.rejects(http.request('/secure'), (error) => {
    assert.equal(error.statusCode, 401)
    assert.equal(error.code, 'SESSION_EXPIRED')
    assert.equal(error.message, '登录已过期')
    assert.ok(error.response)
    return true
  })
  assert.deepEqual(expiredTokens, ['t-1'])
})

test('invalidateSession: false 时 401 不触发失效处理', async () => {
  session.set({ id: 3 }, { token: 't-1' })
  const expiredTokens = []
  http.setUnauthorizedHandler((token) => expiredTokens.push(token))
  env.wx.request = (opts) => opts.success({ statusCode: 401, data: { message: '未登录' } })

  await assert.rejects(http.request('/auth/logout', { method: 'POST', invalidateSession: false }))
  assert.deepEqual(expiredTokens, [])
})

test('网络失败转换为可读错误', async () => {
  const originalConsoleError = console.error
  console.error = () => {}
  env.wx.request = (opts) => opts.fail({ errMsg: 'request:fail timeout' })

  try {
    await assert.rejects(http.request('/slow'), (error) => {
      assert.equal(error.code, 'NETWORK_TIMEOUT')
      assert.match(error.message, /超时/)
      return true
    })
  } finally {
    console.error = originalConsoleError
  }
})
