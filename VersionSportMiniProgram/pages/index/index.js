const { getEnergyDay } = require('../../services/energy.js')
const { getToken: getSessionToken } = require('../../core/session.js')
const { getTodayCheckin, submitTodayCheckin } = require('../../services/checkins.js')
const { getExerciseHistorySummary } = require('../../services/records.js')
const { ROOT_ROUTES, consumePendingRootPage, openRootPage } = require('../../utils/root-nav.js')
const { today, dateLabel, chinaTime } = require('../../utils/energy.js')
const { exerciseLabelMap } = require('../../utils/exercises.js')
const { coachStatus } = require('../../utils/coach-status.js')

function number(value) {
  return Math.round((Number(value) || 0) * 10) / 10
}

function summaryState(response) {
  const summary = response.summary || {}
  return {
    checkedIn: !!response.checked_in,
    checkinTime: String(response.checkin_time || '').slice(11, 16),
    stats: { count: summary.count || 0, duration: number(summary.duration_minutes), score: number(summary.avg_score) },
    exercises: (response.exercise_stats || []).slice(0, 4).map(item => ({
      ...item, name: exerciseLabelMap[item.exercise_type] || item.exercise_type, minutes: number(item.duration_minutes)
    }))
  }
}

Page({
  data: {
    date: '', greeting: '', loggedIn: false, quota: '', checkedIn: false, checkinTime: '',
    checking: false, submitting: false, stats: null, exercises: [], energy: null, energyError: false
  },

  onShow() {
    const pending = consumePendingRootPage()
    if (pending && pending !== ROOT_ROUTES.index) wx.navigateTo({ url: pending })
    return this.reload()
  },

  onPullDownRefresh() {
    this.reload().finally(() => wx.stopPullDownRefresh())
  },

  onUnload() { this.requestId = null },

  async reload() {
    const app = getApp()
    const token = getSessionToken()
    const loggedIn = app.isLoggedIn()
    const day = today()
    const hour = chinaTime().getUTCHours()
    const hello = hour < 6 ? '你好' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好'
    const requestId = this.requestId = (this.requestId || 0) + 1
    const current = () => requestId === this.requestId && token === getSessionToken()
    const setUser = user => {
      this.setData({
        greeting: user && user.username ? hello + '，' + user.username : hello + '，动起来吧',
        quota: coachStatus(user)
      })
    }
    const reset = !loggedIn || this.token !== token || this.day !== day
    this.day = day
    this.token = token
    this.setData({
      date: dateLabel(day), loggedIn, checking: loggedIn, energyError: false,
      ...(reset ? { checkedIn: false, checkinTime: '', stats: null, exercises: [], energy: null } : {})
    })
    setUser(loggedIn && app.globalData.userInfo)
    if (!loggedIn) return
    const id = app.globalData.userId
    await Promise.all([
      app.loadUserProfile().then(user => { if (current() && user) setUser(user) }),
      getEnergyDay(day)
        .then(energy => {
          if (current()) this.setData({ energy: { intake: energy.intake_kcal, burn: energy.exercise_kcal } })
        })
        .catch(() => { if (current()) this.setData({ energy: null, energyError: true }) }),
      getTodayCheckin(id)
        .catch(error => {
          if (error.statusCode === 404 && current()) return getExerciseHistorySummary(id, 'today')
          throw error
        })
        .then(result => { if (current()) this.setData(summaryState(result)) })
        .catch(() => { if (current()) this.setData({ stats: null, exercises: [] }) })
        .finally(() => { if (current()) this.setData({ checking: false }) })
    ])
  },

  async handleCheckin() {
    const app = getApp()
    if (!app.isLoggedIn()) return this.login()
    if (this.data.checkedIn) return wx.navigateTo({ url: '/pages/checkin-calendar/checkin-calendar' })
    if (this.data.submitting || this.data.checking) return
    const token = this.token
    this.setData({ submitting: true })
    try {
      const result = await submitTodayCheckin(app.globalData.userId)
      if (token !== getSessionToken()) return
      this.setData(summaryState(result))
      wx.showToast({ title: result.message || '签到成功', icon: 'success' })
    } catch (error) {
      if (token === getSessionToken()) wx.showToast({ title: error.message || '签到失败，请重试', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  },

  login() { wx.navigateTo({ url: '/pages/login/login' }) },
  openCoach() {
    if (!getApp().isLoggedIn()) return this.login()
    wx.navigateTo({ url: '/pages/coach/coach' })
  },
  goToEnergy() { openRootPage(ROOT_ROUTES.energy) },
  addMeal() {
    if (!getApp().isLoggedIn()) return this.login()
    wx.navigateTo({ url: '/pages/energy/meal?date=' + today() })
  },
  goToExercise() { openRootPage(ROOT_ROUTES.exercise) },
  goToHistory() {
    if (!getApp().isLoggedIn()) return this.login()
    wx.navigateTo({ url: '/pages/history/history' })
  },
  goToGuide() {
    wx.showModal({
      title: '使用指南',
      content: '向 AI 教练提问，了解动作要领或训练安排。\n\n在「运动」选择动作，跟练或上传视频，保存后即可在「热量」查看消耗估算。照片快评不计入消耗。\n\n在「热量」按餐记录饮食。点击食物可修改或删除记录。',
      confirmColor: '#175744', showCancel: false
    })
  }
})
