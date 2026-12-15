const { request, uploadFile, buildQuery } = require('../core/http.js')

function getCoachCards(userId) {
  return request(`/coach/cards${buildQuery({ user_id: userId })}`)
}

function getCoachBindingStatus(userId) {
  return request(`/coach/binding/status${buildQuery({ user_id: userId })}`)
}

function requestCoachBinding(payload = {}) {
  return request('/coach/binding/request', { method: 'POST', data: payload })
}

function getCoachDashboard(coachId) {
  return request(`/coach/students/dashboard${buildQuery({ coach_id: coachId })}`)
}

function respondCoachBinding(payload = {}) {
  return request('/coach/binding/respond', { method: 'POST', data: payload })
}

function getCoachChatMessages(userId, targetUserId) {
  return request(`/coach/chat/messages${buildQuery({ user_id: userId, target_user_id: targetUserId })}`)
}

function sendCoachChatMessage(payload = {}) {
  return request('/coach/chat/messages', { method: 'POST', data: payload })
}

function uploadCoachChatMedia(userId, filePath, fieldName = 'file') {
  return uploadFile(`/coach/chat/media/upload${buildQuery({ user_id: userId })}`, filePath, fieldName)
}

function requestLiveGuidance(payload = {}) {
  return request('/coach/live/request', { method: 'POST', data: payload })
}

function getCoachApplicationStatus(userId) {
  return request(`/coach/applications/status${buildQuery({ user_id: userId })}`)
}

function submitCoachApplication(payload = {}) {
  return request('/coach/applications/submit', { method: 'POST', data: payload, timeout: 45000 })
}

function uploadCoachApplicationMedia(userId, filePath, fieldName = 'file') {
  return uploadFile(`/coach/applications/media/upload${buildQuery({ user_id: userId })}`, filePath, fieldName)
}

function getCoachDetail(coachId, viewerId = 0) {
  return request(`/coach/detail${buildQuery({ coach_id: coachId, viewer_id: viewerId })}`)
}

module.exports = {
  getCoachCards,
  getCoachBindingStatus,
  requestCoachBinding,
  getCoachDashboard,
  respondCoachBinding,
  getCoachChatMessages,
  sendCoachChatMessage,
  uploadCoachChatMedia,
  requestLiveGuidance,
  getCoachApplicationStatus,
  submitCoachApplication,
  uploadCoachApplicationMedia,
  getCoachDetail
}
