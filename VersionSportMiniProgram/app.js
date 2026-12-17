const session = require('./core/session.js')
const tracking = require('./core/tracking.js')
const { setUnauthorizedHandler } = require('./core/http.js')
const { DEFAULT_AVATAR, resolveAvatarUrl } = require('./utils/media.js')
const authService = require('./services/auth.js')
const { getUserProfile } = require('./services/user.js')

const LEGACY_SESSION_KEYS = ['userId', 'userInfo', 'isLoggedIn']
const LEGACY_CACHE_KEYS = ['exerciseHistory', 'todayStats', 'userSettings']

function removeLegacyKey(key) {
  try {
    wx.removeStorageSync(key)
  } catch (error) {
    // 已停用的缓存项不应阻断启动或会话失效处理。
  }
}

function warnSessionCache() {
  wx.showModal({
    title: '登录缓存未清除',
    content: '本机可能仍保留登录信息，请清理此小程序的本地数据后再使用。',
    showCancel: false
  })
}

// 必须在任何页面注册前安装，才能拦截 Page()。
tracking.installPageTracking()

App({
  onLaunch() {
    removeLegacyKey('analysisResultPayload')
    setUnauthorizedHandler((token) => this.expireUserSession(token))
    this.restoreSession()
  },

  restoreSession() {
    const restored = session.restore()
    this.syncSessionState()
    if (!restored) LEGACY_SESSION_KEYS.forEach(removeLegacyKey)
  },

  syncSessionState() {
    const user = session.getUser()
    const token = session.getToken()
    if (this.globalData.sessionToken !== token) {
      removeLegacyKey('trainingPlanEditorDraft')
      removeLegacyKey('trainingPlanActiveTab')
      this.globalData.currentExercise = 'squat'
      this.coachConversation = null
      this.followDrafts = null
      this.profileRequest = null
      this.globalData.analysisResult = null
      this.globalData.pendingCoachApplication = null
    }
    this.globalData.userId = session.getUserId()
    this.globalData.sessionToken = token
    this.globalData.isLoggedIn = session.isLoggedIn()
    this.globalData.userInfo = user
    this.globalData.avatarUrl = (user && user.avatarUrl) || this.globalData.defaultAvatar
  },

  isLoggedIn() {
    return session.isLoggedIn()
  },

  startUserSession(response) {
    if (!response || !response.success || typeof response.token !== 'string' || !response.token.trim()) return null
    return this.applyUserSession(response.user, { token: response.token })
  },

  resolveAvatarUrl(url) {
    return resolveAvatarUrl(url, this.globalData.defaultAvatar)
  },

  applyUserSession(user, options = {}) {
    const normalized = session.set(user, options)
    if (!normalized) return null
    this.syncSessionState()
    return normalized
  },

  clearUserSession() {
    const cleared = session.clear()
    this.syncSessionState()
    LEGACY_SESSION_KEYS.forEach(removeLegacyKey)
    return cleared
  },

  clearLocalCache() {
    this.globalData.analysisResult = null
    LEGACY_CACHE_KEYS.forEach(removeLegacyKey)
  },

  async logout() {
    const revoke = this.isLoggedIn() ? authService.logout() : Promise.resolve()
    const cleared = this.clearUserSession()
    this.clearLocalCache()
    try {
      await revoke
      return true
    } catch (error) {
      return error.statusCode === 401
    } finally {
      if (!cleared && !this.isLoggedIn()) warnSessionCache()
    }
  },

  expireUserSession(token) {
    if (!session.isTokenCurrent(token)) return
    const cleared = this.clearUserSession()
    this.clearLocalCache()
    wx.reLaunch({
      url: '/pages/login/login?reason=expired',
      complete: () => { if (!cleared) warnSessionCache() }
    })
  },

  loadUserProfile() {
    if (!this.isLoggedIn()) return Promise.resolve(null)
    const token = session.getToken()
    const userInfo = this.globalData.userInfo
    if (this.profileRequest && this.profileRequest.token === token) return this.profileRequest.promise

    const promise = getUserProfile(session.getUserId())
      .then((res) => {
        if (session.getToken() !== token || !res || !res.user) return null
        // 刷新资料期间，提问或编辑资料可能已写入更晚的账号状态。
        if (this.globalData.userInfo !== userInfo) return this.globalData.userInfo
        return this.applyUserSession(res.user)
      })
      .catch(() => null)
      .finally(() => {
        if (this.profileRequest && this.profileRequest.promise === promise) this.profileRequest = null
      })
    this.profileRequest = { token, promise }
    return promise
  },

  trackUsage(payload = {}) {
    return tracking.trackUsage(payload)
  },

  trackPageView(route = '') {
    return tracking.trackPageView(route)
  },

  globalData: {
    userId: 0,
    sessionToken: '',
    isLoggedIn: false,
    userInfo: null,
    analysisResult: null,
    avatarUrl: DEFAULT_AVATAR,
    defaultAvatar: DEFAULT_AVATAR,
    currentExercise: 'squat'
  }
})
