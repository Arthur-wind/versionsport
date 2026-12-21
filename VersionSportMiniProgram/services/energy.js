const { request, buildQuery } = require('../core/http.js')

function getEnergyDay(date) {
  return request('/energy/day' + buildQuery({ date }))
}

function getEnergyWeek(date) {
  return request('/energy/week' + buildQuery({ date }))
}

function addMeal(data) {
  return request('/energy/meals', { method: 'POST', data })
}

function addMealBatch(data) {
  return request('/energy/meals/batch', { method: 'POST', data })
}

function getRecentMeals() {
  return request('/energy/meals/recent')
}

function updateMeal(id, data) {
  return request('/energy/meals/' + id, { method: 'PUT', data })
}

function deleteMeal(id) {
  return request('/energy/meals/' + id, { method: 'DELETE' })
}

module.exports = {
  getEnergyDay,
  getEnergyWeek,
  addMeal,
  addMealBatch,
  getRecentMeals,
  updateMeal,
  deleteMeal
}
