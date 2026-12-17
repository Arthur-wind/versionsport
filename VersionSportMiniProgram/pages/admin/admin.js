const { getAdminCoachApplications, getAdminOverview } = require('../../services/admin.js')
const { roleLabel: resolveRoleLabel } = require('../../utils/labels.js')
const { requireAdmin } = require('../../core/auth-guard.js')

const APPLICATION_STATUS_OPTIONS = [
  { label: '全部', value: '' },
  { label: '待审核', value: 'pending' },
  { label: '已通过', value: 'approved' },
  { label: '已驳回', value: 'rejected' }
]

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
  },

  onShow() {
    this.loadDashboard()
  },

  initChartSize() {
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    // 页面和卡片左右共占 116rpx，留少量余量给设备像素取整。
    const chartWidth = Math.floor(Number(info.windowWidth || 375) * 0.84)
    this.setData({ chartWidth, chartHeight: 190 })
  },

  async loadDashboard() {
    const user = await requireAdmin('只有管理员可以进入管理后台。')
    if (!user) return

    this.setData({ currentUser: user, loading: true })
    await Promise.all([this.loadOverview(), this.loadApplications()])
    // 图表在 wx:else 内，等画布渲染完成后再绘制。
    this.setData({ loading: false }, () => this.drawCharts())
  },

  async loadOverview() {
    const userId = Number((this.data.currentUser && this.data.currentUser.id) || 0)
    if (!userId) return
    try {
      const response = await getAdminOverview(userId, 14, 6)
      this.setData({
        overview: response.overview || this.data.overview,
        dailySeries: response.daily_series || [],
        monthlySeries: response.monthly_series || []
      })
    } catch (error) {
      wx.showToast({ title: (error && error.message) || '统计加载失败', icon: 'none' })
    }
  },

  async loadApplications() {
    const userId = Number((this.data.currentUser && this.data.currentUser.id) || 0)
    if (!userId) return
    this.setData({ loadingApplications: true })
    try {
      const response = await getAdminCoachApplications(userId, this.data.applicationStatus)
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
    this.drawLineChart('dailyChart', this.data.dailySeries)
    this.drawLineChart('monthlyChart', this.data.monthlySeries, '#288060')
  },

  drawLineChart(canvasId, series = [], color = '#175744') {
    const width = Number(this.data.chartWidth || 320)
    const height = Number(this.data.chartHeight || 220)
    const ctx = wx.createCanvasContext(canvasId, this)
    const padding = { left: 40, right: 22, top: 12, bottom: 30 }

    ctx.setFillStyle('#ffffff')
    ctx.fillRect(0, 0, width, height)

    if (!series.length) {
      ctx.setFillStyle('#60766b')
      ctx.setFontSize(14)
      ctx.fillText('暂无数据', width / 2 - 25, height / 2)
      ctx.draw()
      return
    }

    const values = series.map((item) => Number(item.value || 0))
    const maxValue = Math.max(1, ...values)
    const intervals = Math.min(3, maxValue)
    const stepY = Math.ceil(maxValue / intervals)
    const topValue = stepY * intervals
    const minX = Math.max(padding.left, String(topValue).length * 7 + 10)
    const maxX = width - padding.right
    const minY = padding.top
    const maxY = height - padding.bottom
    const stepX = series.length > 1 ? (maxX - minX) / (series.length - 1) : 0

    ctx.setStrokeStyle('#e1eae4')
    ctx.setFillStyle('#60766b')
    ctx.setFontSize(12)
    ctx.setLineWidth(1)
    ctx.beginPath()
    for (let i = 0; i <= intervals; i++) {
      const y = maxY - (i / intervals) * (maxY - minY)
      const label = String(i * stepY)
      ctx.fillText(label, minX - 10 - label.length * 7, y + 4)
      ctx.moveTo(minX, y)
      ctx.lineTo(maxX, y)
    }
    ctx.stroke()

    ctx.setStrokeStyle(color)
    ctx.setLineWidth(3)
    ctx.beginPath()
    values.forEach((value, index) => {
      const x = minX + stepX * index
      const y = maxY - ((value / topValue) * (maxY - minY))
      if (index === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()

    values.forEach((value, index) => {
      const x = minX + stepX * index
      const y = maxY - ((value / topValue) * (maxY - minY))
      ctx.setFillStyle(color)
      ctx.beginPath()
      ctx.arc(x, y, 3.5, 0, Math.PI * 2)
      ctx.fill()
    })

    const labelIndexes = [0, Math.floor((series.length - 1) / 2), series.length - 1].filter((value, index, arr) => arr.indexOf(value) === index)
    ctx.setFillStyle('#60766b')
    ctx.setFontSize(12)
    labelIndexes.forEach((index) => {
      const item = series[index]
      const x = minX + stepX * index
      const label = String(item.label || item.date || item.month || '')
      ctx.fillText(label, Math.max(0, x - label.length * 3.5), height - 8)
    })

    ctx.draw()
  }
})
