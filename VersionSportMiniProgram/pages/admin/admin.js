const API = require('../../utils/api.js')

const APPLICATION_STATUS_OPTIONS = [
  { label: '全部', value: '' },
  { label: '待审核', value: 'pending' },
  { label: '已通过', value: 'approved' },
  { label: '已驳回', value: 'rejected' }
]

function resolveRoleLabel(role) {
  if (role === 'vip') return 'VIP用户'
  if (role === 'coach') return '教练'
  if (role === 'admin') return '管理员'
  return '普通用户'
}

function buildApplicationList(applications = []) {
  return applications.map((application) => {
    return {
      ...application,
      applicantRoleLabel: resolveRoleLabel(application.applicant && application.applicant.role),
      specialties: (application.basic_info && application.basic_info.specialties) || '',
      intro: (application.basic_info && application.basic_info.self_intro) || ''
    }
  })
}

Page({
  data: {
    loading: true,
    loadingApplications: false,
    currentUser: null,
    overview: {
      user_total: 0,
      active_user_total: 0,
      usage_total: 0,
      role_counts: { normal: 0, vip: 0, coach: 0 }
    },
    dailySeries: [],
    monthlySeries: [],
    chartWidth: 320,
    chartHeight: 220,
    applications: [],
    applicationStatus: 'pending',
    applicationStatusOptions: APPLICATION_STATUS_OPTIONS
  },

  onLoad() {
    this.initChartSize()
    this.loadDashboard()
  },

  onShow() {
    this.loadDashboard()
  },

  initChartSize() {
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    const chartWidth = Math.max(300, Number(info.windowWidth || 375) - 64)
    this.setData({ chartWidth, chartHeight: 220 })
  },

  async loadDashboard() {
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
        content: '只有管理员可以进入管理后台。',
        showCancel: false,
        success: () => wx.navigateBack({ delta: 1 })
      })
      return
    }

    this.setData({ currentUser: user, loading: true })
    await Promise.all([this.loadOverview(), this.loadApplications()])
    this.setData({ loading: false })
  },

  async loadOverview() {
    const userId = Number((this.data.currentUser && this.data.currentUser.id) || 0)
    if (!userId) return
    try {
      const response = await API.getAdminOverview(userId, 14, 6)
      this.setData({
        overview: response.overview || this.data.overview,
        dailySeries: response.daily_series || [],
        monthlySeries: response.monthly_series || []
      })
      this.drawCharts()
    } catch (error) {
      wx.showToast({ title: (error && error.message) || '统计加载失败', icon: 'none' })
    }
  },

  async loadApplications() {
    const userId = Number((this.data.currentUser && this.data.currentUser.id) || 0)
    if (!userId) return
    this.setData({ loadingApplications: true })
    try {
      const response = await API.getAdminCoachApplications(userId, this.data.applicationStatus)
      this.setData({ applications: buildApplicationList(response.applications || []) })
    } catch (error) {
      wx.showToast({ title: (error && error.message) || '申请列表加载失败', icon: 'none' })
    } finally {
      this.setData({ loadingApplications: false })
    }
  },

  openUserManagement() {
    wx.navigateTo({ url: '/pages/admin-users/admin-users' })
  },

  onApplicationStatusTap(e) {
    const applicationStatus = String(e.currentTarget.dataset.status || '')
    this.setData({ applicationStatus }, () => this.loadApplications())
  },

  openApplicationDetail(e) {
    const appIndex = Number(e.currentTarget.dataset.appIndex)
    const application = this.data.applications[appIndex]
    if (!application) return
    // 将完整申请数据暂存到 globalData，供详情页使用
    const app = getApp()
    app.globalData.pendingCoachApplication = application
    wx.navigateTo({ url: '/pages/admin-coach-detail/admin-coach-detail' })
  },

  previewApplicationImages(e) {
    const appIndex = Number(e.currentTarget.dataset.appIndex)
    const sectionIndex = Number(e.currentTarget.dataset.sectionIndex)
    const imageIndex = Number(e.currentTarget.dataset.imageIndex)
    const application = this.data.applications[appIndex]
    if (!application) return
    const section = (application.previewSections || [])[sectionIndex]
    if (!section || !section.urls || !section.urls.length) return
    const current = section.urls[imageIndex] || section.urls[0]
    wx.previewImage({ current, urls: section.urls })
  },

  drawCharts() {
    this.drawLineChart('dailyChart', this.data.dailySeries, '#2f80ed')
    this.drawLineChart('monthlyChart', this.data.monthlySeries, '#f26a4b')
  },

  drawLineChart(canvasId, series = [], color = '#2f80ed') {
    const width = Number(this.data.chartWidth || 320)
    const height = Number(this.data.chartHeight || 220)
    const ctx = wx.createCanvasContext(canvasId, this)
    const padding = { left: 40, right: 20, top: 20, bottom: 36 }

    ctx.setFillStyle('#ffffff')
    ctx.fillRect(0, 0, width, height)

    if (!series.length) {
      ctx.setFillStyle('#90a0b8')
      ctx.setFontSize(14)
      ctx.fillText('暂无数据', width / 2 - 25, height / 2)
      ctx.draw()
      return
    }

    const values = series.map((item) => Number(item.value || 0))
    const maxValue = Math.max(1, ...values)
    const minX = padding.left
    const maxX = width - padding.right
    const minY = padding.top
    const maxY = height - padding.bottom
    const stepX = series.length > 1 ? (maxX - minX) / (series.length - 1) : 0

    ctx.setStrokeStyle('#e5ecf7')
    ctx.setLineWidth(1)
    ctx.beginPath()
    ctx.moveTo(minX, minY)
    ctx.lineTo(minX, maxY)
    ctx.lineTo(maxX, maxY)
    ctx.stroke()

    ctx.setStrokeStyle(color)
    ctx.setLineWidth(3)
    ctx.beginPath()
    series.forEach((item, index) => {
      const x = minX + stepX * index
      const y = maxY - ((Number(item.value || 0) / maxValue) * (maxY - minY))
      if (index === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()

    series.forEach((item, index) => {
      const x = minX + stepX * index
      const y = maxY - ((Number(item.value || 0) / maxValue) * (maxY - minY))
      ctx.setFillStyle(color)
      ctx.beginPath()
      ctx.arc(x, y, 3.5, 0, Math.PI * 2)
      ctx.fill()
    })

    const labelIndexes = [0, Math.floor((series.length - 1) / 2), series.length - 1].filter((value, index, arr) => arr.indexOf(value) === index)
    ctx.setFillStyle('#7a8ba5')
    ctx.setFontSize(12)
    labelIndexes.forEach((index) => {
      const item = series[index]
      const x = minX + stepX * index
      const label = String(item.label || item.date || item.month || '')
      ctx.fillText(label, Math.max(0, x - 16), height - 12)
    })

    ctx.draw()
  }
})
