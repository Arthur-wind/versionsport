const { request, buildQuery } = require('../core/http.js')

function getTodayCheckin(userId) {
  return request(`/checkins/today${buildQuery({ user_id: userId })}`)
}

function submitTodayCheckin(userId) {
  return request('/checkins/today', { method: 'POST', data: { user_id: userId } })
}

function getCheckinCalendar(userId, year, month) {
  return request(`/checkins/calendar${buildQuery({ user_id: userId, year, month })}`)
}

module.exports = {
  getTodayCheckin,
  submitTodayCheckin,
  getCheckinCalendar
}
