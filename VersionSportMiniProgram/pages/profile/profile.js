const API = require('../../utils/api.js')

function resolveRoleLabel(role) {
  if (role === 'coach') return '\u6559\u7ec3'
  if (role === 'admin') return '\u7ba1\u7406\u5458'
  return 'VIP'
}

function resolveRoleClass(role) {
  if (role === 'coach') return 'identity-badge-coach'
  if (role === 'vip') return 'identity-badge-vip'
  if (role === 'admin') return 'identity-badge-admin'
  return 'identity-badge-normal'
}

Page({
  data: {
    text: {
      loginPrompt: '\u70b9\u51fb\u767b\u5f55/\u6ce8\u518c',
      loginDesc: '\u767b\u5f55\u540e\u540c\u6b65\u5934\u50cf\u3001\u6635\u79f0\u548c\u8fd0\u52a8\u6570\u636e',
      editText: '\u7f16\u8f91',
      wechatLogin: '\u5fae\u4fe1\u767b\u5f55',
      accountLogin: '\u8d26\u53f7\u767b\u5f55',
      ageUnit: '\u5c81',
      profileDone: '\u5df2\u5b8c\u5584\u4e2a\u4eba\u8d44\u6599',
      previewUnavailable: '\u6682\u65e0\u53ef\u9884\u89c8\u5934\u50cf',
      statsTitle: '\u4eca\u65e5\u8fd0\u52a8\u7edf\u8ba1',
      totalCount: '\u603b\u8fd0\u52a8\u6b21\u6570',
      totalDurationLine1: '\u603b\u8fd0\u52a8\u65f6\u957f',
      totalDurationLine2: '(\u5206\u949f)',
      avgScore: '\u5e73\u5747\u5f97\u5206',
      history: '\u8fd0\u52a8\u8bb0\u5f55',
      achievements: '\u6210\u5c31\u7cfb\u7edf',
      goals: '\u7d2f\u8ba1\u7b7e\u5230',
      coachEntry: '\u6211\u7684\u6559\u7ec3',
      coachStudentEntry: '\u6211\u7684\u5b66\u5458',
      adminEntry: '\u7ba1\u7406\u540e\u53f0',
      applyCoachEntry: '\u7533\u8bf7\u6210\u4e3a\u6559\u7ec3',
      vipEntry: 'VIP\u5165\u53e3',
      feedback: '\u610f\u89c1\u53cd\u9988',
      version: '\u7248\u672c 1.0.0',
      vipOnlyPrompt: '\u5347\u7ea7\u4e3aVIP\u540e\u624d\u53ef\u8fdb\u5165',
      achievementsPending: '\u6210\u5c31\u7cfb\u7edf\u5f00\u53d1\u4e2d',
      coachAlready: '\u5f53\u524d\u5df2\u662f\u6559\u7ec3\u8eab\u4efd',
      adminHold: '\u7ba1\u7406\u5458\u8bf7\u4f7f\u7528\u7ba1\u7406\u540e\u53f0',
      feedbackTitle: '\u610f\u89c1\u53cd\u9988',
      feedbackContent: '\u8bf7\u901a\u8fc7\u4ee5\u4e0b\u65b9\u5f0f\u8054\u7cfb\u6211\u4eec\n\n\u90ae\u7bb1\uff1afeedback@example.com\n\u7535\u8bdd\uff1a400-800-1234'
    },
    isLoggedIn: false,
    avatarUrl: '/images/icons/default.png',
    userName: '\u70b9\u51fb\u767b\u5f55/\u6ce8\u518c',
    userDesc: '\u767b\u5f55\u540e\u540c\u6b65\u5934\u50cf\u3001\u6635\u79f0\u548c\u8fd0\u52a8\u6570\u636e',
    editButtonText: '\u7f16\u8f91',
    identityBadgeText: '',
    identityBadgeClass: 'identity-badge-normal',
    coachEntryLabel: '\u6211\u7684\u6559\u7ec3',
    showCoinBadge: false,
    coinBalance: 0,
    showVipEntry: true,
    showCoachApplyEntry: false,
    todayStats: { count: 0, duration: 0, avgScore: 0 },
    currentUser: null
  },

  onLoad() {
    this.refreshPage()
  },

  onShow() {
    this.refreshPage()
  },

  async refreshPage() {
    await this.syncProfile()
    await this.loadTodayStats()
  },

  getDefaultAvatar() {
    return '/images/icons/default.png'
  },

  buildUserDesc(user) {
    if (!user || !user.id) return this.data.text.loginDesc

    const parts = []
    if (user.login_type === 'wechat') parts.push(this.data.text.wechatLogin)
    else if (user.login_type === 'account') parts.push(this.data.text.accountLogin)
    if (user.gender) parts.push(user.gender)
    if (user.age) parts.push(`${user.age}${this.data.text.ageUnit}`)
    if (user.height_cm) parts.push(`${user.height_cm}cm`)
    if (user.weight_kg) parts.push(`${user.weight_kg}kg`)
    return parts.length ? parts.join(' / ') : this.data.text.profileDone
  },

  resolveCoachEntryLabel(user) {
    if (user && user.role === 'admin') return this.data.text.adminEntry
    return user && user.role === 'coach' ? this.data.text.coachStudentEntry : this.data.text.coachEntry
  },

  async syncProfile() {
    const app = getApp()
    const fallback = this.getDefaultAvatar()

    if (!app.isLoggedIn || !app.isLoggedIn()) {
      this.setData({
        isLoggedIn: false,
        avatarUrl: fallback,
        userName: this.data.text.loginPrompt,
        userDesc: this.data.text.loginDesc,
        editButtonText: this.data.text.editText,
        identityBadgeText: '',
        identityBadgeClass: 'identity-badge-normal',
        coachEntryLabel: this.data.text.coachEntry,
        showCoinBadge: false,
        coinBalance: 0,
        showVipEntry: true,
        showCoachApplyEntry: false,
        currentUser: null
      })
      return
    }

    const user = await app.loadUserProfile(true)
    const latestUser = user || (app.globalData && app.globalData.userInfo) || null
    const avatarUrl = (latestUser && latestUser.avatarUrl) || (app.globalData && app.globalData.avatarUrl) || fallback
    const role = (latestUser && latestUser.role) || 'normal'
    const coinBalance = Number((latestUser && latestUser.coin_balance) || 0)

    this.setData({
      isLoggedIn: true,
      avatarUrl,
      userName: (latestUser && latestUser.username) || '\u5df2\u767b\u5f55\u7528\u6237',
      userDesc: this.buildUserDesc(latestUser),
      editButtonText: this.data.text.editText,
      identityBadgeText: resolveRoleLabel(role),
      identityBadgeClass: resolveRoleClass(role),
      coachEntryLabel: this.resolveCoachEntryLabel(latestUser),
      showCoinBadge: role === 'normal' || role === 'vip',
      coinBalance,
      showVipEntry: role === 'normal' || role === 'vip',
      showCoachApplyEntry: role === 'normal' || role === 'vip',
      currentUser: latestUser
    })
  },

  async loadTodayStats() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      this.setData({ todayStats: { count: 0, duration: 0, avgScore: 0 } })
      return
    }

    try {
      const response = await API.getExerciseHistorySummary(app.globalData.userId, 'today')
      const summary = response.summary || {}
      this.setData({
        todayStats: {
          count: Number(summary.count || 0),
          duration: Number(summary.duration_minutes || 0),
          avgScore: Number(summary.avg_score || 0)
        }
      })
    } catch (error) {
      this.setData({ todayStats: { count: 0, duration: 0, avgScore: 0 } })
    }
  },

  goToLoginPage() {
    wx.navigateTo({ url: '/pages/login/login' })
  },

  goToEditPage() {
    wx.navigateTo({ url: '/pages/profile-edit/profile-edit' })
  },

  openUserEntry() {
    const app = getApp()
    if (app.isLoggedIn && app.isLoggedIn()) {
      this.goToEditPage()
      return
    }
    this.goToLoginPage()
  },

  previewAvatar() {
    const avatarUrl = String(this.data.avatarUrl || '').trim()
    const fallback = this.getDefaultAvatar()
    if (!this.data.isLoggedIn || !avatarUrl || avatarUrl === fallback) {
      wx.showToast({ title: this.data.text.previewUnavailable, icon: 'none' })
      return
    }

    wx.previewImage({
      current: avatarUrl,
      urls: [avatarUrl]
    })
  },

  onAvatarTap() {
    this.previewAvatar()
  },

  onEditProfile() {
    this.openUserEntry()
  },

  onHistory() {
    const app = getApp()
    if (app.isLoggedIn && app.isLoggedIn()) {
      wx.navigateTo({ url: '/pages/history/history' })
      return
    }
    this.goToLoginPage()
  },

  onAchievements() {
    wx.showToast({ title: this.data.text.achievementsPending, icon: 'none' })
  },

  onGoals() {
    const app = getApp()
    if (app.isLoggedIn && app.isLoggedIn()) {
      wx.navigateTo({ url: '/pages/checkin-calendar/checkin-calendar' })
      return
    }
    this.goToLoginPage()
  },

  onCoachEntry() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      this.goToLoginPage()
      return
    }

    const user = this.data.currentUser || (app.globalData && app.globalData.userInfo) || null
    const role = (user && user.role) || 'normal'

    if (role === 'admin') {
      wx.navigateTo({ url: '/pages/admin/admin' })
      return
    }

    if (role === 'normal') {
      wx.showModal({
        title: '\u63d0\u793a',
        content: this.data.text.vipOnlyPrompt,
        showCancel: false
      })
      return
    }

    wx.navigateTo({ url: '/pages/analysis/analysis?mode=coach' })
  },

  onCoachApply() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      this.goToLoginPage()
      return
    }

    const user = this.data.currentUser || (app.globalData && app.globalData.userInfo) || null
    const role = (user && user.role) || 'normal'

    if (role === 'coach') {
      wx.showToast({ title: this.data.text.coachAlready, icon: 'none' })
      return
    }
    if (role === 'admin') {
      wx.showToast({ title: this.data.text.adminHold, icon: 'none' })
      return
    }

    wx.navigateTo({ url: '/pages/coach-apply/coach-apply' })
  },

  onVipEntry() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      this.goToLoginPage()
      return
    }
    wx.navigateTo({ url: '/pages/vip/vip' })
  },

  onFeedback() {
    wx.showModal({
      title: this.data.text.feedbackTitle,
      content: this.data.text.feedbackContent,
      showCancel: false
    })
  }
})
