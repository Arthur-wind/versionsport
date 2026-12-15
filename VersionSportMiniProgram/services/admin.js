const { request, buildQuery } = require('../core/http.js')

function getAdminOverview(userId, days = 14, months = 6) {
  return request(`/admin/app/overview${buildQuery({ user_id: userId, days, months })}`)
}

function getAdminUserDetail(userId, targetUserId) {
  return request(`/admin/app/users/detail${buildQuery({ user_id: userId, target_user_id: targetUserId })}`)
}

function getAdminUsers(userId, keyword = '', role = '') {
  return request(`/admin/app/users${buildQuery({ user_id: userId, keyword, role })}`)
}

function updateAdminUserRole(payload = {}) {
  return request('/admin/app/users/role', { method: 'POST', data: payload })
}

function getAdminCoachApplications(userId, status = '') {
  return request(`/admin/app/coach-applications${buildQuery({ user_id: userId, status })}`)
}

function reviewAdminCoachApplication(payload = {}) {
  return request('/admin/app/coach-applications/review', { method: 'POST', data: payload })
}

module.exports = {
  getAdminOverview,
  getAdminUserDetail,
  getAdminUsers,
  updateAdminUserRole,
  getAdminCoachApplications,
  reviewAdminCoachApplication
}
