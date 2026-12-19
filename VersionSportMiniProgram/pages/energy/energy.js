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
      title: '热量怎么算？',
      content: '摄入只汇总已记录的饮食。未记录的餐次留空。\n\n运动额外消耗按（MET − 1）× 训练时的体重（公斤）× 训练小时数估算。MET 参考《2024 成人体力活动汇编》。修改体重只影响新训练，缺少当时体重的记录无法估算。\n\n按北京时间分日，不含静息代谢、日常活动和照片快评，不能用于判断全天能量缺口。',
      showCancel: false, confirmText: '知道了', confirmColor: '#175744'
    })
  }
})
