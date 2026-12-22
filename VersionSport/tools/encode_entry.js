// 仅离线评测。使用待测版本的相机监听器和编码器，微信平台、存储和传输由内存替身提供。
const fs = require('node:fs')
const path = require('node:path')
const [dir, mode, exerciseType] = process.argv.slice(2)
const mini = name => require(path.join(dir, name))
const { wx } = mini('tests/helpers/wx-env.js').installWxStub()
const { captured } = mini('tests/helpers/miniprogram-runtime.js').installMiniProgramRuntime()
let now = 100000, listener, socket, page, camera, failure
Date.now = () => now
const messages = []
const follow = mode === 'follow'
mini('app.js')
const app = captured.apps[0]
global.getApp = () => app
app.onLaunch()
app.applyUserSession({ id: 7 }, { token: 'local-replay' })
mini('utils/privacy.js').setConsent('camera', true)
wx.authorize = ({ success }) => success()
wx.arrayBufferToBase64 = bytes => Buffer.from(bytes).toString('base64')
wx.createCameraContext = () => ({
  onCameraFrame(fn) {
    listener = fn
    return { start() {}, stop() {} }
  }
})
wx.connectSocket = () => {
  socket = {
    onOpen(fn) { this.open = fn },
    onMessage(fn) { this.receive = fn },
    onClose() {}, onError() {}, close() {},
    send({ data }) { messages.push(data) }
  }
  return socket
}

// Python 发来的每个事件由一个小端长度和数据体组成，避免原始像素的额外 JSON 转码。
function read(size) {
  const bytes = Buffer.allocUnsafeSlow(size)
  for (let p = 0; p < size;) {
    const n = fs.readSync(0, bytes, p, size - p)
    if (!n) throw Error('回放输入中断')
    p += n
  }
  return bytes
}

function reply() {
  if (failure) throw Error(failure)
  const prefix = Buffer.alloc(5)
  for (const data of messages.splice(0)) {
    const bytes = Buffer.from(data)
    prefix[0] = typeof data === 'string' ? 1 : 2
    prefix.writeUInt32LE(bytes.length, 1)
    fs.writeSync(1, prefix)
    for (let p = 0; p < bytes.length;) p += fs.writeSync(1, bytes, p, bytes.length - p)
  }
  fs.writeSync(1, Buffer.alloc(5))
}

async function main() {
  if (follow) {
    camera = mini('utils/follow-camera.js').openFollowCamera({
      exerciseType, planId: 1, groupIndex: 0, token: 'local-replay',
      onResult(result) {
        // 以准备五秒且已收到就位信号为前置条件。此处只测一组持续相机工作流。
        if (!result.work && result.stable && result.capture_ms >= 5000) camera.startWork()
      },
      onError(message) { failure = message }
    })
  } else {
    mini('pages/realtime/realtime.js')
    const def = captured.pages[0]
    page = { ...def, data: { ...def.data }, route: 'pages/realtime/realtime',
      setData(patch) { Object.assign(this.data, patch) } }
    page.onLoad({ exerciseType })
    page.onShow()
    await page.startTraining()
  }
  socket.open()
  for (;;) {
    const event = JSON.parse(read(read(4).readUInt32LE()))
    if (event.type === 'close') break
    if (event.type === 'frame') {
      const { width, height, ms } = event
      now = 100000 + ms
      // 独立的首帧实验，模拟服务能力已知，仅改变第一张画面的编码。原生回放不切换此标志。
      const firstI420 = mode === 'compact' && !page.session.hasFrame
      if (firstI420) page.session.compact = true
      listener({ width, height, data: read(width * height * 4).buffer })
      if (firstI420) page.session.compact = false
    } else if (event.type === 'stop') {
      if (follow) camera.finish()
      else page.toggleAnalysis()
    } else {
      socket.receive({ data: JSON.stringify(event) })
    }
    reply()
  }
  if (camera) camera.close()
  if (page) page.onUnload()
}

main().catch(err => { console.error(err); process.exitCode = 1 })
