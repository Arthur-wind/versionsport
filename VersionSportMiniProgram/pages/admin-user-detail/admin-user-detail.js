const API = require('../../utils/api.js')
const { exerciseLabelMap } = require('../../utils/exercises.js')

function resolveRoleText(role) {
  if (role === 'vip') return 'VIP用户'
  if (role === 'coach') return '教练'
  if (role === 'admin') return '管理员'
  return '普通用户'
}

function resolveLoginTypeText(loginType) {
  if (loginType === 'wechat') return '微信登录'
  return '账号登录'
}

function buildMaterialSections(application) {
  if (!application || !application.materials) return []
  const materials = application.materials || {}
  const sections = [
    { key: 'national_certificates', title: '国家职业资格证书', note: '', urls: materials.national_certificates || [] },
    { key: 'cbba_certificates', title: 'CBBA 证书', note: materials.cbba_note || '', urls: materials.cbba_certificates || [] },
    { key: 'emergency_certificates', title: '急救证书', note: '', urls: materials.emergency_certificates || [] },
    { key: 'physique_photos', title: '训练痕迹形体照', note: '', urls: materials.physique_photos || [] },
    { key: 'competition_results', title: '竞赛成绩', note: materials.competition_note || '', urls: materials.competition_results || [] },
    { key: 'international_certificates', title: '国际认证证书', note: materials.international_note || '', urls: materials.international_certificates || [] },
    { key: 'health_reports', title: '健康证明', note: '', urls: materials.health_reports || [] },
    { key: 'no_crime_records', title: '无犯罪记录证明', note: '', urls: materials.no_crime_records || [] },
    { key: 'success_case_images', title: '成功案例', note: materials.success_cases_note || '', urls: materials.success_case_images || [] }
  ]

  return sections
    .map((item) => ({ ...item, urls: (item.urls || []).map((url) => API.resolveMediaUrl(url)) }))
    .filter((item) => item.note || item.urls.length)
}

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
      scoreText: `${Number(summary.avg_score || 0)} 分`
    }
  })
}

function decorateExerciseStats(stats = []) {
  return stats.map((item) => ({
    ...item,
    name: exerciseLabelMap[item.exercise_type] || item.exercise_type || '未知动作',
    sessionsText: `${Number(item.sessions || 0)} 次`,
    durationText: `${Number(item.duration_minutes || 0)} 分钟`,
    scoreText: `${Number(item.avg_score || 0)} 分`
  }))
}

function decorateRecentRecords(records = []) {
  return records.map((item) => ({
    ...item,
    name: exerciseLabelMap[item.exercise_type] || item.exercise_type || '未知动作',
    scoreText: `${Number(item.score || 0)} 分`,
    countText: `${Number(item.count || 0)} 次`,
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
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      setTimeout(() => wx.navigateTo({ url: '/pages/login/login' }), 250)
      return
    }

    const user = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
    if (!user || user.role !== 'admin') {
      wx.showModal({
        title: '无权限',
        content: '只有管理员可以查看用户详情。',
        showCancel: false,
        success: () => wx.navigateBack({ delta: 1 })
      })
      return
    }

    this.setData({ currentUser: user })
    this.loadDetail()
  },

  async loadDetail() {
    const adminId = Number((this.data.currentUser && this.data.currentUser.id) || 0)
    const targetUserId = Number(this.data.targetUserId || 0)
    if (!adminId || !targetUserId) return

    this.setData({ loading: true })
    try {
      const response = await API.getAdminUserDetail(adminId, targetUserId)
      const user = response.user || {}
      const coachApplication = response.coach_application || null
      const history = response.history || {}
      this.setData({
        loading: false,
        user: {
          ...user,
          avatarUrl: user.avatar_url ? API.resolveMediaUrl(user.avatar_url) : '/images/icons/default.png',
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