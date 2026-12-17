const { request, uploadFile, buildQuery } = require('../core/http.js')

function getUserProfile(userId) {
  return request(`/user/profile${buildQuery({ user_id: userId })}`)
}

function updateUserProfile(userId, payload) {
  return request(`/user/profile/update${buildQuery({ user_id: userId })}`, { method: 'POST', data: payload })
}

function sendPhoneCode(phone) {
  return request('/user/recovery-phone/send', { method: 'POST', data: { phone } })
}

function verifyPhone(body) {
  return request('/user/recovery-phone/confirm', { method: 'POST', data: body })
}

function uploadUserAvatar(userId, filePath) {
  return uploadFile(`/user/avatar/upload${buildQuery({ user_id: userId })}`, filePath, 'avatar')
}

module.exports = {
  getUserProfile,
  updateUserProfile,
  sendPhoneCode,
  verifyPhone,
  uploadUserAvatar
}
