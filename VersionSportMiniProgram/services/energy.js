const { request, buildQuery } = require('../core/http.js')

function getEnergyDay(date) {
  return request('/energy/day' + buildQuery({ date }))
}

function addMeal(data) {
  return request('/energy/meals', { method: 'POST', data })
}

function updateMeal(id, data) {
  return request('/energy/meals/' + id, { method: 'PUT', data })
}

function deleteMeal(id) {
  return request('/energy/meals/' + id, { method: 'DELETE' })
}

module.exports = {
  getEnergyDay,
  addMeal,
  updateMeal,
  deleteMeal
}
