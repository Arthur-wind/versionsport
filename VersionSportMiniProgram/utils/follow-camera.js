const session = require('../core/session.js')
const { hasConsent } = require('./privacy.js')
const { openExerciseSocket } = require('./websocket.js')
const { exerciseLabelMap } = require('./exercises.js')
const { SETTLE_MS, frameInterval, adaptStream } = require('./capture-view.js')

const HEADER_BYTES = 24
const MAX_IN_FLIGHT = 2
const FIRST_RESULT_MS = 8000
const FEEDBACK_MS = 2500
const LAST_RESULT_MS = 800

// 按像素中心对齐。双线性采样减轻细小关节移动时缩图造成的位置跳变。
function axis(source, target) {
  const offsets = new Int32Array(target)
  const weights = new Float32Array(target)
  for (let i = 0; i < target; i++) {
    const point = (i + 0.5) * source / target - 0.5
    const base = Math.min(source - 2, Math.floor(point))
    offsets[i] = base
    weights[i] = point - base
  }
  return { offsets, weights }
}

function interpolate(src, i, stride, dx, dy) {
  const top = src[i] + (src[i + 4] - src[i]) * dx
  const bottom = src[i + stride] + (src[i + stride + 4] - src[i + stride]) * dx
  return Math.round(top + (bottom - top) * dy)
}

// I420，亮度全分辨率，色度各取 2×2 均值。与服务端 OpenCV COLOR_YUV2BGR_I420 配对。
function packPixels(src, stride, out, width, height, horizontal, vertical) {
  let u = width * height
  let v = u + width * height / 4
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      let red = 0, green = 0, blue = 0
      for (let k = 0; k < 4; k++) {
        const col = x + (k & 1)
        const row = y + (k >> 1)
        const i = vertical.offsets[row] * stride + horizontal.offsets[col] * 4
        const dx = horizontal.weights[col]
        const dy = vertical.weights[row]
        const r = interpolate(src, i, stride, dx, dy)
        const g = interpolate(src, i + 1, stride, dx, dy)
        const b = interpolate(src, i + 2, stride, dx, dy)
        out[row * width + col] = 16 + ((66 * r + 129 * g + 25 * b + 128) >> 8)
        red += r
        green += g
        blue += b
      }
      out[u++] = 128 + ((-38 * red - 74 * green + 112 * blue + 512) >> 10)
      out[v++] = 128 + ((112 * red - 94 * green - 18 * blue + 512) >> 10)
    }
  }
}

function encodeI420(frame, maxSide = 384, headerBytes = 0) {
  const { data, width: w, height: h } = frame
  if (!Number.isInteger(w) || !Number.isInteger(h) || !data || data.byteLength !== w * h * 4 ||
      Math.min(w, h) < 64 || !Number.isInteger(maxSide) || maxSide < 64 || maxSide > 480) {
    throw new Error('相机画面格式无效')
  }
  const factor = Math.min(1, maxSide / Math.max(w, h))
  const even = n => 2 * Math.min(Math.floor(n / 2), Math.round(n * factor / 2))
  const width = even(w)
  const height = even(h)
  if (Math.min(width, height) < 64) throw new Error('相机画面过窄')
  const bytes = new ArrayBuffer(headerBytes + width * height * 1.5)
  packPixels(new Uint8Array(data), w * 4, new Uint8Array(bytes, headerBytes),
    width, height, axis(w, width), axis(h, height))
  return { width, height, bytes }
}

function encodeFrame(frame, { seq, captureMs, planId, groupIndex, work }, maxSide = 384) {
  const { width, height, bytes } = encodeI420(frame, maxSide, HEADER_BYTES)
  const out = new Uint8Array(bytes)
  const header = new DataView(bytes)
  out.set([86, 83, 70, 49]) // VSF1，小端序，最后一字节保留为 0
  header.setUint16(4, width, true)
  header.setUint16(6, height, true)
  header.setUint32(8, seq, true)
  header.setUint32(12, captureMs, true)
  header.setUint32(16, planId, true)
  header.setUint16(20, groupIndex, true)
  header.setUint8(22, work ? 1 : 0)
  return bytes
}

// 每次进入或恢复一组都新建连接。等待表只存帧编号、采样时间和阶段，不缓存相机画面。
function openFollowCamera({ exerciseType, planId, groupIndex, token, onResult, onError, onLatency }) {
  const owner = session.getUserId()
  const interval = frameInterval(exerciseType)
  const pending = new Map()
  let socket, listener, timer, finishing, resolveFinish
  let deadline = Infinity
  let closed = false, work = false
  let firstAt = null, lastAt = null, seq = 0, delivered = 0
  let supportsFinish = false, settling = false, sentWork = false
  const stream = { maxSide: 384, slow: 0, fast: 0 }

  function stopFrames() {
    const current = listener
    listener = null
    try { if (current) current.stop() } catch (error) {}
  }

  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    stopFrames()
    pending.clear()
    try { if (socket) socket.close({ code: 1000 }) } catch (error) {}
    if (resolveFinish) resolveFinish()
  }

  function fail(message) {
    if (closed) return
    close()
    if (!finishing) onError(message)
  }

  function allowed() {
    if (closed) return false
    if (!session.isTokenCurrent(token) || session.getUserId() !== owner) {
      fail('登录状态已变更，请重新进入')
      return false
    }
    if (!hasConsent('camera')) {
      fail('相机授权已关闭，已停止动作识别')
      return false
    }
    if (Date.now() > deadline) {
      if (finishing) close()
      else timeout()
      return false
    }
    return true
  }

  function timeout() { fail('未及时收到动作识别结果，请检查相机或网络后重试') }

  function watch(delay) {
    clearTimeout(timer)
    deadline = Date.now() + delay
    timer = setTimeout(finishing ? close : timeout, delay)
  }

  function send(frame) {
    if (closed || finishing) return
    const now = Date.now()
    if (lastAt !== null && now - lastAt < interval) return
    if (!allowed() || pending.size >= MAX_IN_FLIGHT) return
    if (firstAt === null) firstAt = now
    const captureMs = now - firstAt
    if (captureMs > 86400000) return fail('本次识别时间过长，请重新进入')
    lastAt = now
    try {
      const data = encodeFrame(frame, { seq: ++seq, captureMs, planId, groupIndex, work }, stream.maxSide)
      if (work) sentWork = true
      pending.set(seq, { captureMs, work, sentAt: now })
      socket.send({ data, fail: () => fail('相机画面发送失败，请检查网络') })
    } catch (error) {
      fail('无法处理相机画面，请重新开启相机')
    }
  }

  function listen() {
    if (finishing || listener || !allowed()) return
    try {
      listener = wx.createCameraContext().onCameraFrame(send)
      listener.start({ fail: () => fail('无法读取相机画面，请检查微信权限') })
    } catch (error) {
      fail('当前设备无法读取相机画面，请在微信真机上重试')
    }
  }

  function control(message) {
    try {
      socket.send({ data: JSON.stringify(message), fail: () => fail('成绩确认失败，请检查网络') })
    } catch (error) {
      fail('成绩确认失败，请检查网络')
    }
  }

  function requestSettlement() {
    if (!supportsFinish || !sentWork) return close()
    if (settling || !allowed()) return
    settling = true
    control({ type: 'finish', seq })
  }

  function receive(message) {
    if (!allowed() || !message) return
    if (message.type === 'error') return fail(message.message || '动作识别失败')
    if (message.type === 'final_result') {
      if (settling && message.seq === seq && message.work === true && message.capture_ms === lastAt - firstAt) {
        onResult(message, Date.now() - lastAt)
        close()
      }
      return
    }
    if (message.type !== 'analysis_result') return
    const sent = pending.get(message.seq)
    if (!sent || message.capture_ms !== sent.captureMs || message.work !== sent.work) return
    pending.delete(message.seq)
    // 连线与首帧可等待较长时间，但过旧的姿态绝不能用来判断用户此刻是否就位。
    const latency = Date.now() - sent.sentAt
    if (sent.work && onLatency) onLatency(latency)
    if (message.seq > delivered && sent.work === work && latency >= 0 && latency < FEEDBACK_MS) {
      delivered = message.seq
      adaptStream(stream, latency)
      if (!work && !supportsFinish && message.supports_finish === true) {
        supportsFinish = true
        control({ type: 'settle_v1' })
        if (closed) return
      }
      if (!finishing) watch(FEEDBACK_MS)
      onResult(message, latency)
    }
    if (finishing && !pending.size) requestSettlement()
  }

  function startWork() {
    if (finishing || work || !allowed()) return
    work = true
    watch(FEEDBACK_MS)
  }

  function finish() {
    if (closed) return Promise.resolve()
    if (finishing) return finishing
    finishing = new Promise(resolve => { resolveFinish = resolve })
    stopFrames()
    // 停采、排空与最终确认共用一个截止时间，部分回包不延长等待。
    watch(supportsFinish ? SETTLE_MS : LAST_RESULT_MS)
    if (!pending.size) requestSettlement()
    return finishing
  }

  function disconnected(event) {
    if (closed) return
    const code = event && event.code
    if (code === 4401 && session.isTokenCurrent(token)) {
      close()
      getApp().expireUserSession(token)
      onError('登录已过期，请重新登录')
      return
    }
    fail('实时识别连接已断开，请重试')
  }

  if (!Number.isInteger(planId) || planId < 1 || planId > 0xffffffff ||
      !Number.isInteger(groupIndex) || groupIndex < 0 || groupIndex >= 160 ||
      !Object.prototype.hasOwnProperty.call(exerciseLabelMap, exerciseType)) {
    fail('无效的训练计划或动作')
  } else if (allowed()) {
    watch(FIRST_RESULT_MS)
    try {
      const id = 'follow-' + Date.now() + '-' + Math.random().toString(36).slice(2)
      socket = openExerciseSocket(exerciseType, id, {
        open: listen, message: receive, error: disconnected, close: disconnected
      }, 'follow')
      // connectSocket 在配置错误时可能同步触发 fail。
      if (closed) socket.close({ code: 1000 })
    } catch (error) {
      fail('无法连接实时识别服务，请检查网络')
    }
  }
  return { startWork, finish, close }
}

module.exports = { openFollowCamera, encodeFrame, encodeI420 }
