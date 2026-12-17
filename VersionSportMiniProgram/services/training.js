const { request, buildQuery } = require('../core/http.js')

function getTrainingPlanHome(userId) {
  return request(`/training-plans/home${buildQuery({ user_id: userId })}`)
}

function createTrainingPlanTemplate(payload = {}) {
  return request('/training-plans/templates', { method: 'POST', data: payload })
}

function toggleTrainingPlanFavorite(payload = {}) {
  return request('/training-plans/templates/favorite', { method: 'POST', data: payload })
}

function createTrainingPlan(payload = {}) {
  return request('/training-plans', { method: 'POST', data: payload })
}

function shareCoachTrainingPlan(payload = {}) {
  return request('/training-plans/coach-share', { method: 'POST', data: payload })
}

function completeTrainingPlan(payload = {}) {
  return request('/training-plans/complete', { method: 'POST', data: payload })
}

function finishFollow(planId, seconds, receipts) {
  return request('/training-plans/follow/finish', {
    method: 'POST', data: { plan_id: planId, seconds, ...(receipts ? { receipts } : {}) }
  })
}

module.exports = {
  finishFollow,
  getTrainingPlanHome,
  createTrainingPlanTemplate,
  toggleTrainingPlanFavorite,
  createTrainingPlan,
  shareCoachTrainingPlan,
  completeTrainingPlan
}
