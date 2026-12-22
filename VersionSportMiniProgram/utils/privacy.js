const session = require('../core/session.js')

// 详情与首次使用的提示共用同一份文案。处理目的或接收方变化时更新存储版本。
const options = [
  {
    key: 'camera', title: '实时动作纠正',
    detail: '开启相机后可预览。开始试做校准、实时训练或 AI 跟练后，服务器会接收抽样画面，用于定位、识别动作、计数和评分。试做不保存成绩。AI 跟练休息或暂停时停止传输。结束或离开页面即停止传输。仅在你确认保存后记录成绩，实时画面不作为视频保存。'
  },
  {
    key: 'upload', title: '上传动作照片或视频',
    detail: '将选中的照片或视频上传到 VersionSport 服务器做姿势分析。分析时会临时处理文件，成功后自动保存动作、得分和反馈等训练记录。原图和视频不随记录保存。'
  },
  {
    key: 'cloud', title: '云端 AI 建议',
    detail: '开启后，第三方 AI 服务可能接收问题、近期对话、性别、年龄、身高、体重和近期训练汇总。动作点评只发送动作、评分等文字，不发送原始影像。关闭后由 VersionSport 服务器提供基础建议。'
  },
  {
    key: 'tracking', title: '使用统计',
    detail: '允许服务器按账号统计页面访问、功能点击、训练开始、结束和保存事件，用于改进体验。统计不包含表单内容、照片或视频。关闭不影响正常使用。'
  }
]

// 每种用途单独存放，避免读取失败后更新一项覆盖其他设置。
const blocked = new Set()
function storageKey(key, userId = session.getUserId()) {
  if (!userId || !options.some(item => item.key === key)) return ''
  return `versionsportPrivacy:v1:${session.apiBase}:${userId}:${key}`
}

function hasConsent(key) {
  const id = storageKey(key)
  if (!id || blocked.has(id)) return false
  try {
    return wx.getStorageSync(id) === true
  } catch (error) {
    return false
  }
}

function revoke(id) {
  try {
    wx.removeStorageSync(id)
  } catch (error) {
    try {
      wx.setStorageSync(id, false)
    } catch (writeError) {
      // 本机写入失败时也立即阻止本次运行继续处理。
      blocked.add(id)
      return false
    }
  }
  blocked.delete(id)
  return true
}

function setConsent(key, enabled) {
  const id = storageKey(key)
  if (!id || typeof enabled !== 'boolean') return false
  if (!enabled) return revoke(id)
  try {
    wx.setStorageSync(id, true)
    blocked.delete(id)
    return true
  } catch (error) {
    return false
  }
}

function clearConsents(userId = session.getUserId()) {
  if (!userId) return true
  return options.map(item => revoke(storageKey(item.key, userId))).every(Boolean)
}

async function requestConsent(key) {
  if (hasConsent(key)) return true
  const item = options.find(option => option.key === key)
  const token = session.getToken()
  if (!item || !token) return false
  const approved = await new Promise(resolve => {
    wx.showModal({
      title: item.title, content: item.detail + '\n\n可在「隐私与数据」中随时关闭。',
      confirmText: '同意开启', cancelText: '暂不开启', confirmColor: '#175744',
      success: result => resolve(result.confirm === true),
      fail: () => resolve(false)
    })
  })
  if (!approved || !session.isTokenCurrent(token)) return false
  if (setConsent(key, true)) return true
  wx.showToast({ title: '无法保存授权，请检查本机存储', icon: 'none' })
  return false
}

module.exports = { options, hasConsent, setConsent, clearConsents, requestConsent }
