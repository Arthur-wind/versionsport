const config = require('./config.js')
const { authHeader, getConfiguredBaseUrl } = require('../core/http.js')
const { getToken } = require('../core/session.js')

function openExerciseSocket(exerciseType, sessionId, handlers, mode = 'analyze') {
  getConfiguredBaseUrl()
  const token = getToken()
  if (!token) throw new Error('请先登录')

  const socket = wx.connectSocket({
    url: `${config.WS_BASE}/ws/${mode === 'follow' ? 'follow' : 'analyze'}/${sessionId}/${exerciseType}`,
    header: authHeader(token),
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
