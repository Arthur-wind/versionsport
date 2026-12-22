const { request, buildQuery } = require('../core/http.js')

function getExerciseHistorySummary(userId, rangeType = 'today') {
  return request(`/exercise_records/summary${buildQuery({ user_id: userId, range_type: rangeType })}`)
}

function saveExerciseRecord({ score_receipt, ...params } = {}) {
  // 凭证不放在 URL 中，避免被请求日志记录。
  const header = score_receipt ? { 'X-Score-Receipt': score_receipt } : {}
  return request(`/save_exercise_record${buildQuery(params)}`, { method: 'POST', header })
}

module.exports = {
  getExerciseHistorySummary,
  saveExerciseRecord
}
