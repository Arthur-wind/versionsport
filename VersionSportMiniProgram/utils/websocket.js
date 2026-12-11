const config = require("./config.js")

class WebSocketManager {
  constructor() {
    this.ws = null
    this.sessionId = null
    this.isConnected = false
    this.heartbeatTimer = null
    this.messageHandlers = {}
  }

  connect(exerciseType, onOpen, onClose, onError) {
    if (this.isConnected) return
    this.sessionId = Date.now().toString()
    this.ws = wx.connectSocket({ url: `${config.WS_BASE}/ws/analyze/${this.sessionId}/${exerciseType}` })

    this.ws.onOpen(() => {
      this.isConnected = true
      this.startHeartbeat()
      onOpen && onOpen()
    })

    this.ws.onMessage((res) => {
      try {
        const data = JSON.parse(res.data)
        this.handleMessage(data)
      } catch (e) {
        console.error("解析消息失败", e)
      }
    })

    this.ws.onClose(() => {
      this.isConnected = false
      this.stopHeartbeat()
      onClose && onClose()
    })

    this.ws.onError((err) => {
      this.isConnected = false
      onError && onError(err)
    })
  }

  handleMessage(data) {
    const { type, ...rest } = data
    if (type && this.messageHandlers[type]) this.messageHandlers[type](rest)
    if (data.error && this.messageHandlers.error) this.messageHandlers.error({ message: data.error })
  }

  on(type, handler) { this.messageHandlers[type] = handler }
  off(type) { delete this.messageHandlers[type] }

  send(data) {
    if (!this.isConnected || !this.ws) return false
    this.ws.send({ data: JSON.stringify(data) })
    return true
  }

  sendFrame(imageData) { return this.send({ type: "frame", data: imageData }) }
  reset() { return this.send({ type: "reset" }) }

  startHeartbeat() {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      if (this.isConnected) this.send({ type: "ping" })
    }, 30000)
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  close() {
    this.stopHeartbeat()
    if (this.ws) {
      this.ws.close()
      this.ws = null
    }
    this.isConnected = false
    this.sessionId = null
  }
}

module.exports = new WebSocketManager()