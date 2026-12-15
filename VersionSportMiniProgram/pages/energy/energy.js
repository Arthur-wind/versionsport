const { getEnergyDay } = require('../../services/energy.js')
const { getToken: getSessionToken } = require('../../core/session.js')
const { buildQuery } = require('../../core/http.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')
const { today, shiftDay, dateLabel, mealGroups, durationLabel } = require('../../utils/energy.js')

Page({
  data: {
    date: '', today: '', label: '', loading: false, loggedIn: false,
    error: '', day: null, groups: [], activities: []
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
  },

  async loadDay(date, reset = false) {
    const requestId = this.requestId = (this.requestId || 0) + 1
    const token = getSessionToken()
    this.setData({
      date, label: dateLabel(date, date.slice(0, 4) !== this.data.today.slice(0, 4)),
      loading: !!token, error: '',
      ...(reset || date !== this.data.date || !token ? { day: null, groups: [], activities: [] } : {})
    })
    if (!token) return
    try {
      const day = await getEnergyDay(date)
      if (requestId !== this.requestId || token !== getSessionToken()) return
      if (day.date !== date) throw new Error('日期不匹配，请刷新')
      this.setData({
        day,
        groups: mealGroups(day.meals),
        activities: day.exercises.map(item => ({ ...item, duration: durationLabel(item.duration_seconds) }))
      })
    } catch (error) {
      if (requestId !== this.requestId || token !== getSessionToken()) return
      this.setData({ day: null, groups: [], activities: [], error: error.message || '暂时无法读取记录' })
    } finally {
      if (requestId === this.requestId) this.setData({ loading: false })
    }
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
    const { type, id } = event.currentTarget.dataset
    const url = '/pages/energy/meal' + buildQuery({ date: this.data.date, type, id })
    wx.navigateTo({ url })
  },

  login() { wx.navigateTo({ url: '/pages/login/login' }) },
  editWeight() { wx.navigateTo({ url: '/pages/profile-edit/profile-edit' }) },
  startTraining() { openRootPage(ROOT_ROUTES.exercise) },
  goToHistory() { wx.navigateTo({ url: '/pages/history/history' }) },

  explain() {
    wx.showModal({
      title: '热量怎么算？',
      content: '饮食按每份总热量相加，常用食物按可食重量换算。\n\n运动估算使用《2024 成人体力活动汇编》的代谢当量，按（MET − 1）× 当前体重（公斤）× 训练小时数计算。修改体重会更新历史估算。\n\n只统计有时长的训练，不含静息代谢、日常活动和照片快评。记录按北京时间分日，仅供参考。',
      showCancel: false, confirmText: '知道了', confirmColor: '#175744'
    })
  }
})
