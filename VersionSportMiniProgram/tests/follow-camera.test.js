const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')
const { wx, storage } = installWxStub()
const { appStub } = installMiniProgramRuntime()
const { setConsent } = require('../utils/privacy.js')
const session = require('../core/session.js')
const { encodeFrame, openFollowCamera } = require('../utils/follow-camera.js')

const metadata = { seq: 257, captureMs: 65545, planId: 65537, groupIndex: 159, work: true }
function image(width = 80, height = 64) {
  return { width, height, data: new ArrayBuffer(width * height * 4) }
}
function header(bytes) {
  const v = new DataView(bytes)
  return {
    width: v.getUint16(4, true), height: v.getUint16(6, true),
    seq: v.getUint32(8, true), captureMs: v.getUint32(12, true), planId: v.getUint32(16, true),
    groupIndex: v.getUint16(20, true), work: v.getUint8(22) === 1
  }
}

let socket, listener, now, errors, results, expired, active, timers
const originals = { setTimeout, clearTimeout, now: Date.now }
beforeEach(() => {
  now = 10000
  errors = []
  results = []
  expired = []
  timers = new Map()
  socket = listener = active = null
  Date.now = () => now
  global.setTimeout = (fn, ms) => {
    const timer = { fn, due: now + ms }
    timers.set(timer, timer)
    return timer
  }
  global.clearTimeout = key => timers.delete(key)
  storage.data.clear()
  session.set({ id: 7 }, { token: 's7' })
  setConsent('camera', true)
  appStub.expireUserSession = token => expired.push(token)
  wx.connectSocket = opts => {
    socket = {
      opts, sent: [], closed: 0,
      onOpen(fn) { this.open = fn },
      onClose(fn) { this.disconnect = fn },
      onError(fn) { this.error = fn },
      onMessage(fn) { this.reply = msg => fn({ data: JSON.stringify(msg) }) },
      send(request) { this.sent.push(request) },
      answer(index, overrides = {}) {
        const info = header(this.sent[index].data)
        this.reply({ type: 'analysis_result', seq: info.seq, work: info.work, capture_ms: info.captureMs, ...overrides })
      },
      close() { this.closed++; this.disconnect({ code: 1000 }) }
    }
    return socket
  }
  wx.createCameraContext = () => ({
    onCameraFrame(fn) {
      listener = {
        stopped: 0, frame: (ms = 100, frame = image()) => { now += ms; fn(frame) },
        start(opts) { this.fail = opts.fail },
        stop() { this.stopped++ }
      }
      return listener
    }
  })
})
afterEach(() => {
  if (active) active.close()
  Date.now = originals.now
  global.setTimeout = originals.setTimeout
  global.clearTimeout = originals.clearTimeout
  assert.equal(timers.size, 0)
})
function elapse(ms) {
  now += ms
  for (const timer of timers.values()) {
    if (timer.due <= now) {
      timers.delete(timer)
      timer.fn()
    }
  }
}
function create(overrides = {}) {
  active = openFollowCamera({
    exerciseType: 'squat', planId: 64, groupIndex: 0, token: 's7',
    onResult: msg => results.push(msg), onError: msg => errors.push(msg), ...overrides
  })
  return active
}

test('跟练新协议仅在定位协商一次，收齐末帧后核对最终序号和时刻再关闭', async () => {
  create()
  socket.open()
  listener.frame()
  socket.answer(0, { supports_finish: true })
  assert.deepEqual(JSON.parse(socket.sent[1].data), { type: 'settle_v1' })
  listener.frame()
  socket.answer(2, { supports_finish: true, stable: true })
  active.startWork()
  listener.frame()
  listener.frame()
  const done = active.finish()
  socket.answer(4)
  assert.equal(socket.sent.length, 5)
  socket.answer(3)
  assert.deepEqual(JSON.parse(socket.sent[5].data), { type: 'finish', seq: 4 })
  const final = { type: 'final_result', seq: 4, work: true, capture_ms: 300, receipt: 'last' }
  socket.reply({ ...final, seq: 3 })
  socket.reply({ ...final, capture_ms: 200 })
  assert.equal(socket.closed, 0)
  socket.reply(final)
  await done
  socket.reply(final)
  assert.equal(socket.closed, 1)
  assert.deepEqual(results.filter(m => m.type === 'final_result'), [final])
})

test('跟练正式结算和末帧共享 1200 毫秒截止时间，延迟样本排除定位、重复和超时', async () => {
  const latencies = []
  create({ onLatency: ms => latencies.push(ms) })
  socket.open()
  listener.frame()
  socket.answer(0, { supports_finish: true, stable: true })
  active.startWork()
  listener.frame()
  const done = active.finish()
  elapse(800)
  socket.answer(2)
  socket.answer(2)
  assert.equal(socket.closed, 0)
  elapse(400)
  assert.equal(socket.closed, 1)
  await done
  socket.reply({ type: 'final_result', work: true, seq: 2, capture_ms: 100, receipt: 'late' })
  assert.deepEqual(latencies, [800])
  assert.equal(results.at(-1).type, 'analysis_result')
})

test('VSF1 二进制小端帧保留时序、计划和组次，横竖画面等比缩小并按 Y、U、V 排列', () => {
  const rgba = image(640, 480)
  const pixels = new Uint8Array(rgba.data)
  for (let y = 0; y < 480; y++) {
    for (let x = 0; x < 640; x++) pixels[4 * (y * 640 + x) + (x < 320 ? 0 : 2)] = 255
  }
  const bytes = encodeFrame(rgba, metadata)
  const plane = 384 * 288
  assert.deepEqual(header(bytes), { width: 384, height: 288, ...metadata })
  assert.equal(bytes.byteLength, 24 + 1.5 * plane)
  const view = new Uint8Array(bytes)
  assert.equal(String.fromCharCode(...view.slice(0, 4)), 'VSF1')
  assert.equal(view[23], 0)
  const color = x => [view[24 + x], view[24 + plane + x / 2], view[24 + 1.25 * plane + x / 2]]
  assert.deepEqual(color(0), [82, 90, 240])
  assert.deepEqual(color(382), [41, 240, 110])
  const portrait = header(encodeFrame(image(359, 641), metadata))
  assert.deepEqual([portrait.width, portrait.height], [216, 384])
  assert.throws(() => encodeFrame({ ...rgba, width: 639 }, metadata))
  assert.throws(() => encodeFrame(image(64, 900), metadata))
})

test('双线性采样保留缩图边界信息，色度使用整个 2×2 块的均值', () => {
  const frame = image(128, 128)
  const source = new Uint8Array(frame.data)
  for (let row = 0; row < frame.height; row++) {
    for (let x = 0; x < frame.width; x += 2) {
      const begin = (row * frame.width + x) * 4
      source.fill(255, begin, begin + 3)
    }
  }
  const output = new Uint8Array(encodeFrame(frame, metadata, 64))
  assert.ok(output.subarray(24, 24 + 4096).every(y => y === 126))
  assert.ok(output.subarray(24 + 4096).every(c => c === 128))
  source.fill(0)
  source[0] = 255
  const original = new Uint8Array(encodeFrame(frame, metadata))
  assert.equal(original[24 + 128 * 128], 119)
  assert.equal(original[24 + 128 * 128 * 1.25], 156)
  assert.equal(source[0], 255)
})

test('无授权、错误会话或错误计划都不连接，连接后撤回授权立即停止', () => {
  setConsent('camera', false)
  create()
  assert.equal(socket, null)
  setConsent('camera', true)
  create({ token: 'other' })
  create({ groupIndex: 160 })
  create({ planId: 0 })
  assert.equal(socket, null)
  create()
  assert.match(socket.opts.url, /\/ws\/follow\/[^/]+\/squat$/)
  assert.equal(socket.opts.header.Authorization, 'Bearer s7')
  socket.open()
  listener.frame()
  setConsent('camera', false)
  listener.frame()
  assert.equal(socket.sent.length, 1)
  assert.equal(socket.closed, 1)
  assert.equal(listener.stopped, 1)
  socket.answer(0)
  assert.deepEqual(results, [])
  assert.match(errors.at(-1), /授权/)
})

test('跟练向页面传递本地测量的反馈延迟，保留动作参考字段', () => {
  const review = { model: 'form-v1', label: 'good' }
  create({ onResult: (message, latency) => results.push([message.form_review, latency]) })
  socket.open()
  active.startWork()
  listener.frame()
  elapse(370)
  socket.answer(0, { form_review: review, latency: 1 })
  assert.deepEqual(results, [[review, 370]])
})

test('在途上限两帧。忽略未知、过期、错序、重复和跨校准阶段的结果', () => {
  create()
  socket.open()
  listener.frame(0)
  listener.frame(25)
  listener.frame(75)
  listener.frame(100)
  assert.equal(socket.sent.length, 2)
  assert.deepEqual(header(socket.sent[1].data), {
    seq: 2, captureMs: 100, planId: 64, groupIndex: 0, work: false, width: 80, height: 64
  })
  socket.answer(1, { seq: 9 })
  socket.answer(1, { capture_ms: 101 })
  socket.answer(1, { work: true })
  listener.frame()
  assert.equal(socket.sent.length, 2)
  socket.answer(1)
  socket.answer(0)
  socket.answer(1)
  listener.frame()
  active.startWork()
  socket.answer(2)
  assert.deepEqual(results.map(r => r.seq), [2])
  listener.frame()
  socket.answer(3)
  assert.deepEqual(results.map(r => [r.seq, r.work]), [[2, false], [4, true]])
})

test('相机每秒 30 帧、响应 120 毫秒时持续采样，网络在途始终不超过两帧', () => {
  for (const [exerciseType, expected] of [['squat', 50], ['jumping_jack', 75]]) {
    create({ exerciseType })
    socket.open()
    active.startWork()
    let received = 0
    const start = now
    for (let i = 0; i < 150; i++) {
      now = start + Math.round(i * 1000 / 30)
      while (received < socket.sent.length && header(socket.sent[received].data).captureMs + 120 <= now - start) {
        socket.answer(received++)
      }
      listener.frame(0)
      assert.ok(socket.sent.length - received <= 2)
    }
    assert.equal(socket.sent.length, expected)
    active.close()
  }
  assert.deepEqual(errors, [])
})

test('首张画面过时不能通过就位检查，下一张新鲜回包仍可使用', () => {
  create()
  socket.open()
  listener.frame(0)
  elapse(2700)
  socket.answer(0, { at_start: true })
  assert.equal(results.length, 0)
  listener.frame(0)
  socket.answer(1)
  assert.deepEqual(results.map(r => r.seq), [2])
})

test('开合跳在稳定网络上可更密采样，连续高时延降分辨率，网络恢复后再升回', () => {
  create({ exerciseType: 'jumping_jack' })
  socket.open()
  const rgba = image(640, 480)
  listener.frame(0, rgba)
  socket.answer(0)
  listener.frame(66, rgba)
  assert.equal(socket.sent.length, 2)
  for (let i = 1; i <= 4; i++) {
    now += 300
    socket.answer(i)
    listener.frame(0, rgba)
  }
  assert.equal(header(socket.sent[5].data).width, 320)
  for (let i = 5; i < 17; i++) {
    socket.answer(i)
    listener.frame(100, rgba)
  }
  assert.equal(header(socket.sent[17].data).width, 384)
})

test('结束立即停采，最多等待 800 毫秒，期间末帧可结算一次，重复关闭安全', async () => {
  create()
  socket.open()
  active.startWork()
  listener.frame(0)
  listener.frame(100)
  const done = active.finish()
  assert.equal(active.finish(), done)
  assert.equal(listener.stopped, 1)
  listener.frame(0)
  assert.equal(socket.sent.length, 2)
  socket.answer(0)
  assert.equal(socket.closed, 0)
  socket.answer(1, { receipt: 'last' })
  await done
  active.close()
  socket.answer(1)
  assert.equal(socket.closed, 1)
  assert.equal(listener.stopped, 1)
  assert.equal(results.length, 2)
  assert.equal(results[1].receipt, 'last')
  assert.deepEqual(errors, [])
})

test('末帧等待超时正常结束，手动中断也能解除等待，旧连接回调不影响新连接', async () => {
  create()
  socket.open()
  listener.frame()
  const done = active.finish()
  elapse(800)
  await done
  const old = socket
  create()
  socket.open()
  old.answer(0)
  old.disconnect({ code: 4401 })
  listener.frame()
  const finishing = active.finish()
  active.close()
  await finishing
  assert.deepEqual(expired, [])
  assert.deepEqual(results, [])
  assert.deepEqual(errors, [])
})

test('首帧超时、工作中断和无效回包都能解除连接，不留采集监听器', () => {
  create()
  elapse(8000)
  socket.open()
  assert.equal(listener, null)
  create()
  socket.open()
  listener.frame(0)
  socket.answer(0)
  listener.frame()
  socket.answer(1, { seq: 0 })
  elapse(2400)
  assert.equal(listener.stopped, 1)
  create()
  socket.open()
  listener.frame(0)
  active.startWork()
  elapse(2000)
  socket.answer(0)
  elapse(500)
  assert.equal(errors.length, 3)
  assert.equal(socket.closed, 1)
})

test('换号后丢弃迟到结果，只有当前会话明确收到 4401 才触发失效', () => {
  create()
  socket.open()
  listener.frame()
  session.set({ id: 8 }, { token: 's8' })
  socket.answer(0)
  socket.disconnect({ code: 4401 })
  assert.equal(listener.stopped, 1)
  assert.deepEqual(results, [])
  assert.deepEqual(expired, [])
  setConsent('camera', true)
  create({ token: 's8' })
  socket.disconnect({ code: 4401 })
  socket.disconnect({ code: 4401 })
  assert.deepEqual(expired, ['s8'])
})

test('相机启动失败、发送失败、损坏帧与服务端错误均只触发一次失败', () => {
  const failures = [
    () => listener.fail(),
    () => { listener.frame(); socket.sent[0].fail() },
    () => listener.frame(100, { data: new ArrayBuffer(0), width: 80, height: 64 }),
    () => socket.reply({ type: 'error', message: '无法识别' })
  ]
  for (const fail of failures) {
    create()
    socket.open()
    fail()
    socket.error()
    assert.equal(socket.closed, 1)
    assert.equal(listener.stopped, 1)
  }
  assert.equal(errors.length, failures.length)
})
