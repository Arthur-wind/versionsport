const { request } = require('../core/http.js')

function trackAppUsage(payload = {}) {
  return request('/app/usage/track', { method: 'POST', data: payload })
}

module.exports = {
  trackAppUsage
}
