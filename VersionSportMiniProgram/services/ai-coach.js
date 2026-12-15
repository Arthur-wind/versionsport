const { request } = require('../core/http.js')

function coachChat(payload = {}) {
  return request('/ai/coach/chat', {
    method: 'POST',
    data: payload,
    timeout: 45000
  })
}

module.exports = {
  coachChat
}
