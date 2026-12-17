const { installWxStub } = require('./helpers/wx-env.js')

const env = installWxStub()
const config = require('../utils/config.js')
config.debugNetwork = false

const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const http = require('../core/http.js')
const session = require('../core/session.js')

const API_BASE = 'http://127.0.0.1:8001'

// 在独立的微信环境里加载真实配置代码，仅替换内存副本里的两个部署地址。
function networkConfig(platform, envVersion, device = '', release = '') {
  const source = fs.readFileSync(require.resolve('../utils/config.js'), 'utf8')
    .replace(/^const DEVICE_API_BASE = .*/m, 'const DEVICE_API_BASE = ' + JSON.stringify(device))
    .replace(/^const RELEASE_API_BASE = .*/m, 'const RELEASE_API_BASE = ' + JSON.stringify(release))
  const context = {
    module: {},
    wx: {
      getDeviceInfo: () => ({ platform }),
      getAccountInfoSync: () => ({ miniProgram: { envVersion } })
    }
  }
  vm.runInNewContext(source, context)
  return context.module.exports
}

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

test('模拟器用本机地址，真机开发版优先使用设备地址，留空时复用 HTTPS 服务器', () => {
  const lan = 'http://192.168.1.23:8001'
  const release = 'https://public.example'
  assert.equal(networkConfig('devtools', 'develop', lan, release).API_BASE, API_BASE)
  const device = networkConfig('android', 'develop', lan, release)
  assert.equal(device.API_BASE, lan)
  assert.equal(device.WS_BASE, 'ws://192.168.1.23:8001')
  assert.equal(device.deviceConfigMissing, false)
  assert.equal(networkConfig('ios', 'develop', 'https://qa.example/', release).API_BASE, 'https://qa.example')
  assert.equal(networkConfig('ios', 'develop', '', release).WS_BASE, 'wss://public.example')
})

test('真机拒绝回环、公网明文、非法局域网地址和带路径的配置', () => {
  for (const origin of [
    '', API_BASE, 'http://localhost:8001', 'http://public.example', 'http://203.0.113.5',
    'http://172.32.1.23', 'http://10.0.0.999', 'http://10.0.0.1:65536', 'https://test.example/health'
  ]) {
    const device = networkConfig('android', 'develop', origin)
    assert.equal(device.deviceConfigMissing, true, origin)
    assert.equal(device.API_BASE, '')
    assert.equal(device.WS_BASE, '')
  }
})

test('体验版和正式版只使用发布域名，忽略真机开发地址', () => {
  const lan = 'http://10.0.0.23:8001'
  for (const version of ['trial', 'release']) {
    const valid = networkConfig('ios', version, lan, 'https://public.example/')
    assert.equal(valid.API_BASE, 'https://public.example')
    assert.equal(valid.WS_BASE, 'wss://public.example')
    for (const origin of ['', lan, 'https://10.0.0.23', 'http://public.example']) {
      const invalid = networkConfig('android', version, lan, origin)
      assert.equal(invalid.deviceConfigMissing, false)
      assert.equal(invalid.API_BASE, '')
      assert.equal(invalid.WS_BASE, '')
    }
  }
})

test('真机未配置后端时，微信登录提示开发者并停止请求，正式版隐藏调试细节', async (t) => {
  const original = { ...config }
  t.after(() => Object.assign(config, original))
  Object.assign(config, networkConfig('android', 'develop'))
  const { checkWechatAvailability } = require('../utils/wechat-auth.js')
  const page = { data: {}, setData(data) { Object.assign(this.data, data) } }
  const count = env.calls.requests.length
  assert.equal(await checkWechatAvailability(page), false)
  assert.equal(page.data.checkingWechat, false)
  assert.match(page.data.wechatNotice, /DEVICE_API_BASE/)
  assert.equal(env.calls.requests.length, count)

  Object.assign(config, networkConfig('android', 'release'))
  await assert.rejects(http.request('/health'), { code: 'SERVER_NOT_CONFIGURED', message: '当前版本尚未配置服务器地址' })
  const failure = http.createNetworkError({ errMsg: 'request:fail url not in domain list' }, 'https://test.example')
  assert.match(failure.message, /维护人员/)
  assert.doesNotMatch(failure.message, /AppID|DEVICE_API_BASE|test\.example/)
})

test('开发版区分局域网、HTTPS 合法域名、上传和端口不可达', async (t) => {
  const original = { ...config }
  const uploadFile = env.wx.uploadFile
  t.after(() => {
    Object.assign(config, original)
    env.wx.uploadFile = uploadFile
  })
  Object.assign(config, { API_BASE: 'https://test.example', useLocalDev: true })
  const denied = { errMsg: 'request:fail url not in domain list' }
  const lan = 'http://192.168.0.23:8001/health'
  assert.match(http.createNetworkError(denied, lan).message, /局域网/)
  assert.match(http.createNetworkError(denied, config.API_BASE).message, /request 合法域名/)
  assert.match(http.createNetworkError({ errMsg: 'request:fail EHOSTUNREACH' }, lan).message, /监听地址/)
  assert.equal(http.createNetworkError({ errMsg: 'request:fail ERR_CONNECTION_TIMED_OUT' }, lan).code, 'NETWORK_TIMEOUT')
  env.wx.uploadFile = opts => opts.fail({ errMsg: 'uploadFile:fail url not in domain list' })
  await assert.rejects(http.uploadFile('/avatar', '/tmp/avatar.jpg'), {
    code: 'INVALID_DOMAIN', message: /uploadFile 合法域名/
  })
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
