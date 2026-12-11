const API = require('../../utils/api.js')
const { exerciseLabelMap } = require('../../utils/exercises.js')
const { ROOT_ROUTES, consumePendingRootPage, openRootPage } = require('../../utils/root-nav.js')

Page({
  data: {
    text: {
      headerTitle: 'VersionSport',
      headerSubtitle: '镜头当教练，每一下都到位',
      bannerTitle: '跟你聊聊训练',
      // bannerDesc: '点击进入教练对话',
      bannerAction: '问问教练',
      startExercise: '开练',
      startExerciseDesc: '相机盯着动作，错一个都知道',
      history: '训练记录',
      historyDesc: '看看自己变强了多少',
      guide: '怎么玩',
      guideDesc: '3 分钟上手',
      statsTitle: '今日战报',
      totalCount: '完成组数',
      totalDuration: '总时长',
      avgScore: '平均分',
      checkinTitle: '每日打卡签到',
      checkinPendingStatus: '今天还没签到',
      checkinDoneStatus: '今日已完成签到',
      checkinUnavailableStatus: '签到服务升级中',
      checkinButton: '立即签到',
      checkedInButton: '今日已签到',
      checkinUnavailableButton: '稍后再试',
      loginButton: '去登录',
      checkinTimeLabel: '签到时间',
      checkinLoading: '正在同步今日签到状态...',
      // checkinLoginHint: '登录后即可同步训练记录并完成每日签到。',
      // checkinPendingHint: '点击签到后，会同步你今天的训练项目和时长。',
      checkinDoneHint: '今天已经签到。',
      checkinUnavailableHint: '当前服务器还未同步签到接口，更新后即可使用。'
      // checkinEmpty: '今天还没有训练记录，先去完成一组训练再回来签到吧。'
    },
    todayStats: { count: 0, duration: 0, avgScore: 0 },
    aiQuotaText: '登录后就能跟教练聊天',
    aiQuotaClass: 'ai-quota-default',
    currentUser: null,
    checkin: {
      checkedIn: false,
      available: true,
      statusText: '今天还没签到',
      hintText: '登录后即可同步训练记录并完成每日签到。',
      buttonText: '去登录',
      checkinTimeText: '',
      emptyText: '登录后即可同步训练记录并完成每日签到。',
      exerciseStats: []
    },
    loadingCheckin: false,
    submittingCheckin: false
  },

  onLoad() {
    this.loadHomeData()
  },

  onShow() {
    this.openPendingRootPage()
    this.loadHomeData()
  },

  openPendingRootPage() {
    const pendingRoute = consumePendingRootPage()
    if (!pendingRoute || pendingRoute === ROOT_ROUTES.index) return
    wx.navigateTo({ url: pendingRoute })
  },

  resolveCurrentUserId() {
    const app = getApp()
    return app.isLoggedIn && app.isLoggedIn() ? Number(app.globalData.userId || 0) : 0
  },

  formatNumber(value) {
    const numericValue = Number(value) || 0
    return Number.isInteger(numericValue) ? numericValue : Number(numericValue.toFixed(1))
  },

  buildAiQuotaState(user) {
    if (!user || !user.id) {
      return { text: '登录后就能跟教练聊天', className: 'ai-quota-default' }
    }
    if (user.role === 'coach') {
      return { text: '教练身份，随便问', className: 'ai-quota-coach' }
    }
    if (user.role === 'vip') {
      return { text: 'VIP用户，随便问', className: 'ai-quota-vip' }
    }
    if (user.role === 'admin') {
      return { text: '管理员，随便问', className: 'ai-quota-coach' }
    }
    const remaining = Math.max(0, Number(user.ai_remaining || 0))
    return { text: `剩余 ${remaining}/3 次`, className: remaining > 0 ? 'ai-quota-normal' : 'ai-quota-warning' }
  },

  buildDefaultCheckinState({ isLoggedIn = false, available = true, checkedIn = false } = {}) {
    const { text } = this.data

    if (!isLoggedIn) {
      return {
        checkedIn: false,
        available: true,
        statusText: text.checkinPendingStatus,
        hintText: text.checkinLoginHint,
        buttonText: text.loginButton,
        checkinTimeText: '',
        emptyText: text.checkinLoginHint,
        exerciseStats: []
      }
    }

    if (!available) {
      return {
        checkedIn: false,
        available: false,
        statusText: text.checkinUnavailableStatus,
        hintText: text.checkinUnavailableHint,
        buttonText: text.checkinUnavailableButton,
        checkinTimeText: '',
        emptyText: text.checkinUnavailableHint,
        exerciseStats: []
      }
    }

    return {
      checkedIn,
      available: true,
      statusText: checkedIn ? text.checkinDoneStatus : text.checkinPendingStatus,
      hintText: checkedIn ? text.checkinDoneHint : text.checkinPendingHint,
      buttonText: checkedIn ? text.checkedInButton : text.checkinButton,
      checkinTimeText: '',
      emptyText: text.checkinEmpty,
      exerciseStats: []
    }
  },

  resetHomeData(isLoggedIn = false, available = true) {
    this.setData({
      todayStats: { count: 0, duration: 0, avgScore: 0 },
      checkin: this.buildDefaultCheckinState({ isLoggedIn, available }),
      loadingCheckin: false,
      submittingCheckin: false
    })
  },

  formatCheckinTime(value) {
    const raw = String(value || '').trim()
    if (!raw) return ''
    const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T')
    const target = new Date(normalized)
    if (Number.isNaN(target.getTime())) return raw.slice(11, 16)
    const hours = String(target.getHours()).padStart(2, '0')
    const minutes = String(target.getMinutes()).padStart(2, '0')
    return `${hours}:${minutes}`
  },

  decorateExerciseStats(stats = []) {
    return stats.slice(0, 4).map((item) => {
      const sessions = Number(item.sessions || 0)
      const durationMinutes = this.formatNumber(item.duration_minutes || 0)
      return {
        exercise_type: item.exercise_type,
        name: exerciseLabelMap[item.exercise_type] || item.exercise_type || '未知动作',
        sessionsText: `${sessions} 次`,
        durationText: `${durationMinutes} 分钟`
      }
    })
  },

  formatSummary(summary = {}) {
    return {
      count: Number(summary.count || 0),
      duration: this.formatNumber(summary.duration_minutes || 0),
      avgScore: this.formatNumber(summary.avg_score || 0)
    }
  },

  applyHomePayload(response = {}) {
    const summary = response.summary || {}
    const checkedIn = !!response.checked_in
    const baseState = this.buildDefaultCheckinState({ isLoggedIn: true, available: true, checkedIn })

    this.setData({
      todayStats: this.formatSummary(summary),
      checkin: {
        ...baseState,
        checkinTimeText: this.formatCheckinTime(response.checkin_time),
        exerciseStats: this.decorateExerciseStats(response.exercise_stats || [])
      }
    })
  },

  applyUnavailableState(summaryPayload = {}) {
    const summary = summaryPayload.summary || {}
    const baseState = this.buildDefaultCheckinState({ isLoggedIn: true, available: false })

    this.setData({
      todayStats: this.formatSummary(summary),
      checkin: {
        ...baseState,
        exerciseStats: this.decorateExerciseStats(summaryPayload.exercise_stats || [])
      }
    })
  },

  isNotFoundError(error) {
    return Number(error && error.statusCode) === 404 || String((error && error.message) || '').includes('404')
  },

  async loadLegacyTodaySummary(userId) {
    return API.getExerciseHistorySummary(userId, 'today')
  },

  async refreshUserState() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      const quota = this.buildAiQuotaState(null)
      this.setData({ currentUser: null, aiQuotaText: quota.text, aiQuotaClass: quota.className })
      return null
    }

    const user = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
    const quota = this.buildAiQuotaState(user)
    this.setData({ currentUser: user, aiQuotaText: quota.text, aiQuotaClass: quota.className })
    return user
  },

  async loadHomeData() {
    await this.refreshUserState()
    const userId = this.resolveCurrentUserId()
    if (!userId) {
      this.resetHomeData(false)
      return
    }

    // 服务器已知不可达时，跳过签到请求
    const app = getApp()
    const config = require('../../utils/config.js')
    if (config.serverUnreachable) {
      this.resetHomeData(true, false)
      return
    }

    this.setData({ loadingCheckin: true })
    try {
      const response = await API.getTodayCheckin(userId)
      this.applyHomePayload(response)
    } catch (error) {
      if (this.isNotFoundError(error)) {
        try {
          const legacySummary = await this.loadLegacyTodaySummary(userId)
          this.applyUnavailableState(legacySummary)
        } catch (legacyError) {
          this.resetHomeData(true, false)
        }
      } else {
        this.resetHomeData(true)
      }
    } finally {
      this.setData({ loadingCheckin: false })
    }
  },

  async handleCheckin() {
    const userId = this.resolveCurrentUserId()
    if (!userId) {
      wx.navigateTo({ url: '/pages/login/login' })
      return
    }

    if (!this.data.checkin.available) {
      wx.showToast({ title: '签到服务升级中，请稍后再试', icon: 'none' })
      return
    }

    if (this.data.checkin.checkedIn) {
      wx.showToast({ title: '今天已经签到过了', icon: 'none' })
      return
    }

    if (this.data.submittingCheckin) return

    this.setData({ submittingCheckin: true })
    try {
      const response = await API.submitTodayCheckin(userId)
      this.applyHomePayload(response)
      wx.showToast({ title: response.message || '签到成功', icon: 'success' })
    } catch (error) {
      if (this.isNotFoundError(error)) {
        try {
          const legacySummary = await this.loadLegacyTodaySummary(userId)
          this.applyUnavailableState(legacySummary)
        } catch (legacyError) {
          this.resetHomeData(true, false)
        }
        wx.showToast({ title: '请先同步服务端签到接口', icon: 'none' })
      } else {
        wx.showToast({ title: error.message || '签到失败，请稍后重试', icon: 'none' })
      }
    } finally {
      this.setData({ submittingCheckin: false })
    }
  },

  openCoach() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      wx.navigateTo({ url: '/pages/login/login' })
      return
    }

    const user = this.data.currentUser || (app.globalData && app.globalData.userInfo) || null
    if (user && user.role === 'normal' && Number(user.ai_remaining || 0) <= 0) {
      wx.showModal({
        title: '次数已用完',
        content: '普通用户每天能问3次，升级VIP后不受限制。',
        showCancel: false
      })
      return
    }

    wx.navigateTo({ url: '/pages/coach/coach' })
  },

  goToExercise() {
    openRootPage(ROOT_ROUTES.exercise)
  },

  goToHistory() {
    const app = getApp()
    if (app.isLoggedIn && app.isLoggedIn()) {
      wx.navigateTo({ url: '/pages/history/history' })
      return
    }
    wx.navigateTo({ url: '/pages/login/login' })
  },

  goToGuide() {
    wx.showModal({
      title: '使用指南',
      content: '1. 点首页大卡片找教练聊天。\n2. 普通用户每天3次提问，VIP/教练不限。\n3. 练动作有三种方式：边练边看、录完分析、拍照快评。',
      showCancel: false
    })
  }
})