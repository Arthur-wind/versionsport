const { request, buildQuery } = require('../core/http.js')

function getExerciseHistorySummary(userId, rangeType = 'today') {
  return request(`/exercise_records/summary${buildQuery({ user_id: userId, range_type: rangeType })}`)
}

function saveExerciseRecord(params = {}) {
  return request(`/save_exercise_record${buildQuery(params)}`, { method: 'POST' })
}

module.exports = {
  getExerciseHistorySummary,
  saveExerciseRecord
}
