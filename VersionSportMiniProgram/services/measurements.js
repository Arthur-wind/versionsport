const { request, buildQuery } = require('../core/http.js')

const path = '/body/measurements'

function getMeasurements(end, days) {
  return request(path + buildQuery({ end, days }))
}

function saveMeasurement(date, data) {
  return request(path + '/' + date, { method: 'PUT', data })
}

function deleteMeasurement(date, revision) {
  return request(path + '/' + date + buildQuery({ revision }), { method: 'DELETE' })
}

module.exports = { getMeasurements, saveMeasurement, deleteMeasurement }
