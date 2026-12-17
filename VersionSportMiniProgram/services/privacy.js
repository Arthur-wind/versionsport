const { request, buildQuery } = require('../core/http.js')

function closeAccount(credentials) {
  return request('/user/privacy/close-account', {
    method: 'POST',
    data: { ...credentials, confirm: true },
    timeout: 30000
  })
}

function revokeCoach() {
  return request('/user/privacy/revoke-coach', { method: 'POST' })
}

function listRecords(date) {
  return request('/user/privacy/records' + buildQuery({ date }))
}

function removeRecord(id, size) {
  return request('/user/privacy/records/' + id + buildQuery({ size }), { method: 'DELETE' })
}

module.exports = { closeAccount, revokeCoach, listRecords, removeRecord }
