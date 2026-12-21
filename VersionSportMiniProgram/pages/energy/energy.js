const { getEnergyDay, getEnergyWeek } = require('../../services/energy.js')
const { metrics, nutrientRows, nutrientText, summaryFor, weekView } = require('../../utils/nutrition.js')
const { getToken: getSessionToken } = require('../../core/session.js')
const { buildQuery } = require('../../core/http.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')
const { today, shiftDay, dateLabel, mealGroups, durationLabel } = require('../../utils/energy.js')

Page({
  data: {
    date: '', today: '', label: '', loading: false, loggedIn: false,
    error: '', day: null, groups: [], activities: [], macros: [],
    metrics, metric: 'kcal', expanded: false, trend: null, trendError: ''
  },

  onShow() {
    const current = today()
    const app = getApp()
    const user = app.isLoggedIn() ? app.globalData.userId : 0
    const newUser = user !== this.user
    this.user = user
    const date = newUser || this.data.date === this.data.today ? current : this.data.date
    this.setData({ loggedIn: !!user, today: current })
    return this.loadDay(date, newUser)
  },

  onPullDownRefresh() {
    this.onShow().finally(() => wx.stopPullDownRefresh())
  },

  onUnload() {
    this.requestId = null
    this.week = null
  },

  async loadDay(date, reset = false) {
    const requestId = this.requestId = (this.requestId || 0) + 1
    const token = getSessionToken()
    this.week = null
    this.setData({
      date, label: dateLabel(date, date.slice(0, 4) !== this.data.today.slice(0, 4)),
      loading: !!token, error: '', trend: null, trendError: '',
      ...(reset || !token ? { expanded: false, metric: 'kcal' } : {}),
      ...(reset || date !== this.data.date || !token ? { day: null, groups: [], activities: [], macros: [] } : {})
    })
    if (!token) return
    try {
      const day = await getEnergyDay(date)
      if (requestId !== this.requestId || token !== getSessionToken()) return
      if (day.date !== date) throw new Error('日期不匹配，请刷新')
      this.setData({
        day,
        macros: nutrientRows(day.nutrition || summaryFor(day.meals)),
        groups: mealGroups(day.meals).map(group => ({ ...group, nutrition: nutrientText(group.entries) })),
        activities: day.exercises.map(item => ({ ...item, duration: durationLabel(item.duration_seconds) }))
      })
    } catch (error) {
      if (requestId !== this.requestId || token !== getSessionToken()) return
      this.setData({ day: null, groups: [], activities: [], macros: [], error: error.message || '暂时无法读取记录' })
    } finally {
      if (requestId === this.requestId) this.setData({ loading: false })
    }
    if (this.data.expanded && this.data.day) return this.loadWeek()
  },

  toggleTrend() {
    this.setData({ expanded: !this.data.expanded })
    if (this.data.expanded && !this.week && !this.data.loading) return this.loadWeek()
  },

  async loadWeek() {
    const { date } = this.data
    const token = getSessionToken()
    if (!token || !this.data.day || this.week) return
    const attempt = this.week = {}
    this.setData({ trendError: '' })
    try {
      const { days } = await getEnergyWeek(date)
      if (this.week !== attempt || token !== getSessionToken()) return
      const trend = weekView(days, date, this.data.metric)
      attempt.days = days
      this.setData({ trend })
    } catch (error) {
      if (this.week !== attempt || token !== getSessionToken()) return
      this.week = null
      this.setData({ trendError: '趋势暂不可用，点此重试' })
    }
  },

  selectMetric(event) {
    const metric = event.currentTarget.dataset.key
    if (!metrics.some(item => item.key === metric)) return
    const days = this.week && this.week.days
    this.setData({ metric, trend: days ? weekView(days, this.data.date, metric) : null })
  },

  viewDate(event) {
    const date = event.currentTarget.dataset.date
    if (date >= '1900-01-01' && date < this.data.date) return this.loadDay(date)
  },

  retry() { return this.loadDay(this.data.date) },
  pickDate(event) { return this.loadDay(event.detail.value) },
  backToday() { return this.loadDay(this.data.today) },

  stepDate(event) {
    const date = shiftDay(this.data.date, Number(event.currentTarget.dataset.step))
    if (date <= this.data.today && date >= '1900-01-01') return this.loadDay(date)
  },

  addMeal(event) {
    if (!this.data.loggedIn) return this.login()
    const { type, id, mode } = event.currentTarget.dataset
    const url = '/pages/energy/meal' + buildQuery({ date: this.data.date, type, id, mode })
    wx.navigateTo({ url })
  },

  login() { wx.navigateTo({ url: '/pages/login/login?returnTo=meal' }) },
  editWeight() { wx.navigateTo({ url: '/pages/profile-edit/profile-edit' }) },
  startTraining() { openRootPage(ROOT_ROUTES.exercise) },
  goToHistory() { wx.navigateTo({ url: '/pages/history/history' }) },

  explain() {
    wx.showModal({
      title: '热量与营养怎么算？',
      content: '只汇总已记录的食物。食物库按可食重量估算，手填按本份总量统计。碳水指碳水化合物。未知值留空，0 表示已记录为零。\n\n运动额外消耗按（MET − 1）× 训练时的体重（公斤）× 训练小时数估算。MET 参考《2024 成人体力活动汇编》。修改体重只影响新训练。\n\n按北京时间分日，不含静息代谢、日常活动和照片快评，不能用于判断全天能量缺口。',
      showCancel: false, confirmText: '知道了', confirmColor: '#175744'
    })
  }
})
