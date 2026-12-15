const { request, buildQuery } = require('../core/http.js')

function getVipOverview(userId) {
  return request(`/vip/overview${buildQuery({ user_id: userId })}`)
}

function activateVipMembership(payload = {}) {
  return request('/vip/activate', { method: 'POST', data: payload })
}

module.exports = {
  getVipOverview,
  activateVipMembership
}
