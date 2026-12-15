const API = require('./utils/api.js')
const config = require('./utils/config.js')
const { exerciseOptions } = require('./utils/exercises.js')

const OriginalPage = Page
const SESSION_STORAGE_KEY = 'versionsportSession'
const USAGE_DEBOUNCE_MS = 800
const LIFECYCLE_METHODS = new Set(['onLoad', 'onShow', 'onReady', 'onHide', 'onUnload', 'onPullDownRefresh', 'onReachBottom', 'onShareAppMessage', 'onShareTimeline', 'onPageScroll', 'onTabItemTap'])

function shouldTrackActionMethod(name) {
  if (!name || LIFECYCLE_METHODS.has(name) || /Input$/i.test(name)) return false
  return /^(on[A-Z]|handle[A-Z]|goTo[A-Z]|open[A-Z]|choose[A-Z]|send[A-Z]|request[A-Z])/.test(name)
}

Page = function wrapPage(pageConfig = {}) {
  Object.keys(pageConfig).forEach((name) => {
    if (typeof pageConfig[name] !== 'function' || !shouldTrackActionMethod(name)) return
    const originalMethod = pageConfig[name]
    pageConfig[name] = function trackedAction(...args) {
      try {
        const app = getApp && getApp()
        if (app && typeof app.trackUsage === 'function') {
          void Promise.resolve(app.trackUsage({
            eventType: 'tap',
            eventName: name,
            pagePath: this.route || '',
            extra: { route: this.route || '' }
          })).catch(() => {})
        }
      } catch (error) {}
      return originalMethod.apply(this, args)
    }
  })

  const originalOnShow = pageConfig.onShow
  pageConfig.onShow = function onShowWithTracking(...args) {
    try {
      const app = getApp && getApp()
      if (app && typeof app.trackPageView === 'function') {
        void Promise.resolve(app.trackPageView(this.route || '')).catch(() => {})
      }
    } catch (error) {}

    if (typeof originalOnShow === 'function') {
      return originalOnShow.apply(this, args)
    }
    return undefined
  }
  return OriginalPage(pageConfig)
}

App({
  onLaunch() {
    wx.removeStorageSync('analysisResultPayload')
    this.restoreSession()
  },

  restoreSession() {
    const session = wx.getStorageSync(SESSION_STORAGE_KEY)
    const restored = session && session.apiBase === config.API_BASE
      && this.applyUserSession(session.user, { token: session.token, persist: false })
    if (!restored) this.clearUserSession()
  },

  isLoggedIn() {
    return !!this.globalData.sessionToken && Number(this.globalData.userId || 0) > 0
  },

  startUserSession(response) {
    if (!response || !response.success || typeof response.token !== 'string' || !response.token.trim()) return null
    return this.applyUserSession(response.user, { token: response.token })
  },

  resolveAvatarUrl(url) {
    const value = String(url || '').trim()
    if (!value) return this.globalData.defaultAvatar
    if (/^https?:\/\//.test(value)) return value
    if (value.startsWith('wxfile://') || value.startsWith('file://') || value.startsWith('data:')) return value
    if (value.startsWith('/images/')) return value
    const normalized = value.startsWith('/') ? value : `/${value}`
    return `${config.API_BASE}${normalized}`
  },

  applyUserSession(user, options = {}) {
    const resolvedUserId = Number((user && user.id) || 0)
    const currentUserId = this.globalData.userId
    const token = options.token || (currentUserId === resolvedUserId && this.globalData.sessionToken)
    if (!Number.isInteger(resolvedUserId) || resolvedUserId <= 0 || typeof token !== 'string' || !token.trim()) {
      return null
    }

    const rawAvatarUrl = (user && (user.avatar_url || user.avatarUrl)) || ''
    const avatarUrl = this.resolveAvatarUrl(rawAvatarUrl)
    const normalizedUser = {
      ...(currentUserId === resolvedUserId ? this.globalData.userInfo : null),
      ...(user || {}),
      id: resolvedUserId,
      avatar_url: rawAvatarUrl,
      avatarUrl
    }

    this.globalData.userId = resolvedUserId
    this.globalData.sessionToken = token
    this.globalData.isLoggedIn = true
    this.globalData.avatarUrl = avatarUrl
    this.globalData.userInfo = normalizedUser

    if (options.persist !== false) {
      wx.setStorageSync(SESSION_STORAGE_KEY, { apiBase: config.API_BASE, token, user: normalizedUser })
    }

    return normalizedUser
  },

  clearUserSession() {
    this.coachConversation = null
    this.globalData.userId = 0
    this.globalData.isLoggedIn = false
    this.globalData.sessionToken = ''
    this.globalData.userInfo = null
    this.globalData.avatarUrl = this.globalData.defaultAvatar

    wx.removeStorageSync(SESSION_STORAGE_KEY)
    wx.removeStorageSync('userId')
    wx.removeStorageSync('userInfo')
    wx.removeStorageSync('isLoggedIn')
  },

  clearLocalCache() {
    this.globalData.analysisResult = null
    wx.removeStorageSync('exerciseHistory')
    wx.removeStorageSync('todayStats')
    wx.removeStorageSync('userSettings')
  },

  async logout() {
    const revoke = this.isLoggedIn() ? API.logout() : Promise.resolve()
    this.clearUserSession()
    this.clearLocalCache()
    try {
      await revoke
      return true
    } catch (error) {
      return error.statusCode === 401
    }
  },

  expireUserSession(token) {
    if (!token || this.globalData.sessionToken !== token) return
    this.clearUserSession()
    this.clearLocalCache()
    wx.reLaunch({ url: '/pages/login/login?reason=expired' })
  },

  loadUserProfile() {
    if (!this.isLoggedIn()) return Promise.resolve(null)
    const { sessionToken, userId, userInfo } = this.globalData
    if (this.profileRequest && this.profileRequest.token === sessionToken) return this.profileRequest.promise

    const promise = API.getUserProfile(userId)
      .then((res) => {
        if (this.globalData.sessionToken !== sessionToken || !res || !res.user) return null
        // 刷新资料期间，提问或编辑资料可能已写入更晚的账号状态。
        if (this.globalData.userInfo !== userInfo) return this.globalData.userInfo
        return this.applyUserSession(res.user)
      })
      .catch(() => null)
      .finally(() => {
        if (this.profileRequest && this.profileRequest.promise === promise) this.profileRequest = null
      })
    this.profileRequest = { token: sessionToken, promise }
    return promise
  },

  async trackUsage(payload = {}) {
    if (!config.enableUsageTracking || !this.isLoggedIn()) {
      return false
    }

    const eventType = String(payload.eventType || payload.event_type || 'page_view').trim() || 'page_view'
    const eventName = String(payload.eventName || payload.event_name || payload.pagePath || payload.page_path || eventType).trim() || 'unknown'
    const pagePath = String(payload.pagePath || payload.page_path || '').trim()
    const dedupeEnabled = payload.dedupe !== false
    const key = `${eventType}::${eventName}::${pagePath}`
    const now = Date.now()

    if (dedupeEnabled && this.globalData.lastUsageKey === key && now - this.globalData.lastUsageTime < USAGE_DEBOUNCE_MS) {
      return false
    }

    this.globalData.lastUsageKey = key
    this.globalData.lastUsageTime = now

    try {
      await API.trackAppUsage({
        user_id: Number(this.globalData.userId || 0),
        event_type: eventType,
        event_name: eventName,
        page_path: pagePath,
        extra: payload.extra || {}
      })
      return true
    } catch (error) {
      return false
    }
  },

  trackPageView(route = '') {
    return this.trackUsage({
      eventType: 'page_view',
      eventName: route || 'page_view',
      pagePath: route || ''
    })
  },

  globalData: {
    userId: 0,
    sessionToken: '',
    isLoggedIn: false,
    userInfo: null,
    analysisResult: null,
    avatarUrl: '/images/icons/default.png',
    defaultAvatar: '/images/icons/default.png',
    currentExercise: 'squat',
    exerciseTypes: exerciseOptions,
    lastUsageKey: '',
    lastUsageTime: 0
  }
})
