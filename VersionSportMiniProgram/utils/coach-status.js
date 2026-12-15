// 限额只影响云端服务。即使额度用完，用户仍可继续向本地教练提问。
function coachStatus(user) {
  if (!user || typeof user.ai_cloud_enabled !== 'boolean') return '聊动作，定计划'
  if (user.ai_cloud_enabled) {
    const remaining = Number(user.ai_remaining)
    if (remaining === -1) return '云端提问不限次'
    if (Number.isInteger(remaining) && remaining > 0) return '云端还可提问 ' + remaining + ' 次'
  }
  return '本地中文指导'
}

module.exports = { coachStatus }
