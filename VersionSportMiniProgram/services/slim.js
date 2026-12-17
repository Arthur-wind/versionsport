const { request, buildQuery } = require('../core/http.js')

function previewSlimPlan(preferences) {
  return request('/vip/slim-plan/preview', { method: 'POST', data: preferences })
}

function saveSlimPlan(preferences, previewKey) {
  return request('/vip/slim-plan/save', {
    method: 'POST',
    data: { ...preferences, preview_key: previewKey }
  })
}

function getWeeklyReport(offset) {
  return request('/vip/weekly-report' + buildQuery({ offset }))
}

module.exports = { previewSlimPlan, saveSlimPlan, getWeeklyReport }
