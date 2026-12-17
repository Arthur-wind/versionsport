const { request } = require('../core/http.js')

function getHealth() {
  return request('/health', { authenticated: false, timeout: 5000 })
}

function wechatRegister(payload) {
  return request('/auth/wechat_quick_login', { method: 'POST', data: payload, authenticated: false })
}

function wechatLogin(payload) {
  return request('/auth/wechat_login', { method: 'POST', data: payload, authenticated: false })
}

function accountRegister(payload) {
  return request('/auth/account_register', { method: 'POST', data: payload, authenticated: false })
}

function accountLogin(payload) {
  return request('/auth/account_login', { method: 'POST', data: payload, authenticated: false })
}

function sendPasswordResetCode(phone) {
  return request('/auth/password-reset/send', { method: 'POST', data: { phone }, authenticated: false })
}

function confirmPasswordReset(phone, code, newPassword) {
  return request('/auth/password-reset/confirm', {
    method: 'POST', data: { phone, code, new_password: newPassword }, authenticated: false
  })
}

function logout() {
  return request('/auth/logout', { method: 'POST', timeout: 3000, invalidateSession: false })
}

module.exports = {
  getHealth,
  wechatRegister,
  wechatLogin,
  accountRegister,
  accountLogin,
  sendPasswordResetCode,
  confirmPasswordReset,
  logout
}
