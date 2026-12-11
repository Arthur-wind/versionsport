const API = require('../../utils/api.js')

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

function buildMaterialSections(materials) {
  if (!materials) return []
  const sections = [
    { key: 'national_certificates', title: '国家职业资格证书', note: '', urls: materials.national_certificates || [] },
    { key: 'emergency_certificates', title: '急救证书', note: '', urls: materials.emergency_certificates || [] },
    { key: 'physique_photos', title: '训练痕迹形体照', note: '', urls: materials.physique_photos || [] },
    { key: 'health_reports', title: '健康证明', note: '', urls: materials.health_reports || [] },
    { key: 'no_crime_records', title: '无犯罪记录证明', note: '', urls: materials.no_crime_records || [] },
    { key: 'cbba_certificates', title: 'CBBA 证书', note: (materials.cbba_note || ''), urls: materials.cbba_certificates || [] },
    { key: 'competition_results', title: '竞赛成绩', note: (materials.competition_note || ''), urls: materials.competition_results || [] },
    { key: 'international_certificates', title: '国际认证证书', note: (materials.international_note || ''), urls: materials.international_certificates || [] },
    { key: 'success_case_images', title: '成功案例', note: (materials.success_cases_note || ''), urls: materials.success_case_images || [] }
  ]

  return sections
    .map((item) => ({ ...item, urls: (item.urls || []).map((url) => API.resolveMediaUrl(url)) }))
    .filter((item) => item.note || item.urls.length)
}

Page({
  data: {
    loading: true,
    submitting: false,
    currentUser: null,
    application: {},
    applicant: {},
    basicInfo: {},
    materialSections: [],
    heroBadges: [],
    userInfoItems: []
  },

  onLoad() {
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
        content: '只有管理员可以查看申请详情。',
        showCancel: false,
        success: () => wx.navigateBack({ delta: 1 })
      })
      return
    }

    this.setData({ currentUser: user })

    // 从 globalData 读取暂存的申请数据
    const application = app.globalData.pendingCoachApplication || null
    if (!application) {
      wx.showToast({ title: '申请数据不存在', icon: 'none' })
      setTimeout(() => wx.navigateBack({ delta: 1 }), 300)
      return
    }

    // 清理暂存数据
    app.globalData.pendingCoachApplication = null

    this.renderApplication(application)
  },

  renderApplication(application) {
    const applicant = application.applicant || {}
    const basicInfo = application.basic_info || {}
    const materials = application.materials || {}
    const role = applicant.role || 'normal'

    const metaLine = [
      applicant.gender || '保密',
      applicant.age ? `${applicant.age}岁` : '--岁',
      applicant.height_cm ? `${applicant.height_cm}cm` : '--cm',
      applicant.weight_kg ? `${Number(applicant.weight_kg)}kg` : '--kg'
    ].join(' / ')

    const contactLine = [
      applicant.phone || '未填写手机号',
      applicant.email || '未填写邮箱',
      resolveLoginTypeText(applicant.login_type)
    ].join(' / ')

    const heroBadges = []
    if (role === 'coach') {
      heroBadges.push({ text: applicant.coach_status_text || '空闲', type: 'success' })
    }
    heroBadges.push({ text: `${Number(applicant.coin_balance || 0)} 金币`, type: 'muted' })

    const userInfoItems = [
      { label: '身份', value: applicant.role_name || resolveRoleText(role) },
      { label: '登录方式', value: resolveLoginTypeText(applicant.login_type) },
      { label: '手机号', value: applicant.phone || '未填写' },
      { label: '邮箱', value: applicant.email || '未填写' },
      { label: '性别', value: applicant.gender || '保密' },
      { label: '年龄', value: applicant.age ? `${applicant.age}岁` : '未填写' },
      { label: '身高', value: applicant.height_cm ? `${applicant.height_cm}cm` : '未填写' },
      { label: '体重', value: applicant.weight_kg ? `${Number(applicant.weight_kg)}kg` : '未填写' },
      { label: '会员状态', value: applicant.vip_opened_at ? `已开通 (${applicant.vip_opened_at})` : '未开通' },
      { label: '注册时间', value: applicant.created_at || '--' }
    ]

    this.setData({
      loading: false,
      application,
      applicant: {
        ...applicant,
        avatarUrl: applicant.avatar_url ? API.resolveMediaUrl(applicant.avatar_url) : '/images/icons/default.png',
        roleText: resolveRoleText(role),
        metaLine,
        contactLine
      },
      basicInfo,
      materialSections: buildMaterialSections(materials),
      heroBadges,
      userInfoItems
    })
  },

  approveApplication() {
    this.reviewApplication('approve', '确认通过该教练申请吗？', '管理员审核通过')
  },

  rejectApplication() {
    this.reviewApplication('reject', '确认驳回该教练申请吗？', '管理员审核未通过')
  },

  async reviewApplication(action, confirmMessage, reviewNote) {
    if (this.data.submitting) return

    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: action === 'approve' ? '通过申请' : '驳回申请',
        content: confirmMessage,
        success: (res) => resolve(!!res.confirm),
        fail: () => resolve(false)
      })
    })
    if (!confirmed) return

    this.setData({ submitting: true })
    try {
      const response = await API.reviewAdminCoachApplication({
        admin_user_id: Number((this.data.currentUser && this.data.currentUser.id) || 0),
        application_id: Number(this.data.application.id || 0),
        action,
        review_note: reviewNote
      })
      wx.showToast({ title: response.message || '处理成功', icon: 'success' })
      setTimeout(() => wx.navigateBack({ delta: 1 }), 500)
    } catch (error) {
      wx.showToast({ title: (error && error.message) || '处理失败', icon: 'none' })
      this.setData({ submitting: false })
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
