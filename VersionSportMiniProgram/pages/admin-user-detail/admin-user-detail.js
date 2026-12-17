const { resolveMediaUrl } = require('../../utils/media.js')
const { getAdminUserDetail } = require('../../services/admin.js')
const { exerciseLabelMap } = require('../../utils/exercises.js')
const { buildMaterialSections } = require('../../utils/coach-materials.js')
const {
  loginTypeLabel: resolveLoginTypeText,
  roleLabel: resolveRoleText
} = require('../../utils/labels.js')
const { requireAdmin } = require('../../core/auth-guard.js')

function buildInfoItems(user = {}) {
  const aiText = user.ai_unlimited ? '不限次数' : `${Math.max(0, Number(user.ai_remaining || 0))}/3 次`
  const items = [
    { label: '身份', value: user.role_name || resolveRoleText(user.role) },
    { label: '登录方式', value: resolveLoginTypeText(user.login_type) },
    { label: '手机号', value: user.phone || '未填写' },
    { label: '邮箱', value: user.email || '未填写' },
    { label: '性别', value: user.gender || '保密' },
    { label: '年龄', value: user.age ? `${user.age}岁` : '未填写' },
    { label: '身高', value: user.height_cm ? `${user.height_cm}cm` : '未填写' },
    { label: '体重', value: user.weight_kg ? `${Number(user.weight_kg)}kg` : '未填写' },
    { label: '提问次数', value: aiText },
    { label: '金币', value: `${Number(user.coin_balance || 0)}` },
    { label: 'VIP开通时间', value: user.vip_opened_at || '未开通' },
    { label: '擅长领域', value: user.expertise || '未填写' },
    { label: '注册时间', value: user.created_at || '--' },
    { label: '更新时间', value: user.updated_at || '--' }
  ]

  if (user.role === 'coach') {
    items.splice(12, 0, { label: '教练状态', value: user.coach_status_text || '空闲' })
  }

  return items
}

function formatScore(score) {
  return score == null ? '未评分' : `${Number(score)} 分`
}

function buildSummaryCards(history = {}) {
  const source = [
    { key: 'today', title: '今日' },
    { key: 'week', title: '近7天' },
    { key: 'month', title: '近30天' }
  ]

  return source.map((item) => {
    const summary = history[item.key] || {}
    return {
      title: item.title,
      countText: `${Number(summary.count || 0)} 次`,
      durationText: `${Number(summary.duration_minutes || 0)} 分钟`,
      scoreText: formatScore(summary.avg_score)
    }
  })
}

function decorateExerciseStats(stats = []) {
  return stats.map((item) => ({
    ...item,
    name: exerciseLabelMap[item.exercise_type] || item.exercise_type || '未知动作',
    sessionsText: `${Number(item.sessions || 0)} 次`,
    durationText: `${Number(item.duration_minutes || 0)} 分钟`,
    scoreText: formatScore(item.avg_score)
  }))
}

function decorateRecentRecords(records = []) {
  return records.map((item) => ({
    ...item,
    name: exerciseLabelMap[item.exercise_type] || item.exercise_type || '未知动作',
    scoreText: formatScore(item.score),
    countText: `${Number(item.count || 0)} ${item.is_plan_entry ? '组' : item.exercise_type === 'plank' ? '秒' : '次'}`,
    durationText: `${Number(item.duration_minutes || 0)} 分钟`,
    feedbackText: String(item.feedback || '').trim()
  }))
}

function buildHeroBadges(user = {}, coachApplication = null) {
  const badges = []
  badges.push({ text: user.ai_unlimited ? '不限次' : `剩余 ${Math.max(0, Number(user.ai_remaining || 0))}/3`, type: user.ai_unlimited ? 'primary' : 'muted' })
  if (user.show_coin_balance) badges.push({ text: `${Number(user.coin_balance || 0)} 金币`, type: 'muted' })
  if (user.role === 'coach') badges.push({ text: user.coach_status_text || '空闲', type: user.coach_status === 'busy' ? 'warn' : 'success' })
  if (coachApplication && coachApplication.status_text) {
    badges.push({ text: coachApplication.status_text, type: coachApplication.status === 'pending' ? 'pending' : 'muted' })
  }
  return badges
}

function buildApplicationFacts(application = {}) {
  const basicInfo = application.basic_info || {}
  return [
    { label: '申请状态', value: application.status_text || '--' },
    { label: '提交时间', value: application.submitted_at || '--' },
    { label: '审核时间', value: application.reviewed_at || '尚未审核' },
    { label: '审核备注', value: application.review_note || '无' },
    { label: '擅长方向', value: basicInfo.specialties || '未填写' },
    { label: '自我介绍', value: basicInfo.self_intro || '未填写' },
    { label: '申请备注', value: basicInfo.application_note || '未填写' }
  ]
}

Page({
  data: {
    loading: true,
    currentUser: null,
    targetUserId: 0,
    user: null,
    detailItems: [],
    summaryCards: [],
    weekStats: [],
    monthStats: [],
    recentRecords: [],
    coachApplication: null,
    applicationFacts: [],
    materialSections: [],
    heroBadges: []
  },

  onLoad(options = {}) {
    const targetUserId = Number(options.target_user_id || 0)
    if (!targetUserId) {
      wx.showToast({ title: '用户信息不存在', icon: 'none' })
      return
    }
    this.setData({ targetUserId })
    this.bootstrap()
  },

  async bootstrap() {
    const user = await requireAdmin('只有管理员可以查看用户详情。')
    if (!user) return

    this.setData({ currentUser: user })
    this.loadDetail()
  },

  async loadDetail() {
    const adminId = Number((this.data.currentUser && this.data.currentUser.id) || 0)
    const targetUserId = Number(this.data.targetUserId || 0)
    if (!adminId || !targetUserId) return

    this.setData({ loading: true })
    try {
      const response = await getAdminUserDetail(adminId, targetUserId)
      const user = response.user || {}
      const coachApplication = response.coach_application || null
      const history = response.history || {}
      this.setData({
        loading: false,
        user: {
          ...user,
          avatarUrl: user.avatar_url ? resolveMediaUrl(user.avatar_url) : '/images/icons/default.png',
          roleText: user.role_name || resolveRoleText(user.role),
          metaLine: [user.gender || '保密', user.age ? `${user.age}岁` : '--岁', user.height_cm ? `${user.height_cm}cm` : '--cm', user.weight_kg ? `${Number(user.weight_kg)}kg` : '--kg'].join(' / '),
          contactLine: [user.phone || '未填写手机号', user.email || '未填写邮箱', resolveLoginTypeText(user.login_type)].join(' / ')
        },
        detailItems: buildInfoItems(user),
        summaryCards: buildSummaryCards(history),
        weekStats: decorateExerciseStats(history.week_exercise_stats || []),
        monthStats: decorateExerciseStats(history.month_exercise_stats || []),
        recentRecords: decorateRecentRecords(history.recent_records || []),
        coachApplication,
        applicationFacts: coachApplication ? buildApplicationFacts(coachApplication) : [],
        materialSections: buildMaterialSections(coachApplication),
        heroBadges: buildHeroBadges(user, coachApplication)
      })
    } catch (error) {
      this.setData({ loading: false })
      wx.showToast({ title: (error && error.message) || '加载详情失败', icon: 'none' })
    }
  },

  previewMaterialImages(e) {
    const sectionIndex = Number(e.currentTarget.dataset.sectionIndex)
    const imageIndex = Number(e.currentTarget.dataset.imageIndex)
    const section = (this.data.materialSections || [])[sectionIndex]
    if (!section || !section.urls || !section.urls.length) return
    const current = section.urls[imageIndex] || section.urls[0]
    wx.previewImage({ current, urls: section.urls })
  }
})
