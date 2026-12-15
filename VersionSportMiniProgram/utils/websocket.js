const API = require('./api.js')
const config = require('./config.js')

function openExerciseSocket(exerciseType, sessionId, handlers) {
  API.getConfiguredBaseUrl()
  const token = API.getSessionToken()
  if (!token) throw new Error('请先登录')

  const socket = wx.connectSocket({
    url: `${config.WS_BASE}/ws/analyze/${sessionId}/${exerciseType}`,
    header: API.authHeader(token),
    fail: handlers.error
  })

  socket.onOpen(handlers.open)
  socket.onClose(handlers.close)
  socket.onError(handlers.error)
  socket.onMessage(({ data }) => {
    let message
    try {
      message = JSON.parse(data)
    } catch (error) {
      handlers.error(error)
      return
    }
    handlers.message(message)
  })
  return socket
}

module.exports = { openExerciseSocket }
