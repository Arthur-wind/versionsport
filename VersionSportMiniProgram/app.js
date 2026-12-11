const API = require('./utils/api.js')
const config = require('./utils/config.js')
const { exerciseOptions } = require('./utils/exercises.js')

const OriginalPage = Page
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
    this.restoreSession()
    this.ensureServerReachable()
    if (this.globalData.isLoggedIn) {
      this.loadUserProfile(true)
    }
  },

  /** 快速检测服务器是否可达，不可达时标记并跳过后续网络请求 */
  async ensureServerReachable() {
    try {
      let result = false
      let elapsed = 0

      await new Promise((resolve) => {
        const startTime = Date.now()
        const checkDone = (success) => {
          elapsed = Date.now() - startTime
          result = success
          resolve()
        }

        const requestTask = wx.request({
          url: `${config.API_BASE}/health`,
          timeout: config.healthCheckTimeout,
          success: (res) => checkDone(res.statusCode >= 200 && res.statusCode < 300),
          fail: () => {
            // 快速超时下不再重试
            checkDone(false)
          }
        })

        // 额外的超时兜底（某些版本 success/fail 回调不可靠）
        setTimeout(() => {
          try { requestTask.abort() } catch (e) {}
          if (elapsed === 0) checkDone(false)
        }, config.healthCheckTimeout + 500)
      })

      config.serverUnreachable = !result

      if (!result && config.debugNetwork) {
        console.warn(`[VersionSport] 服务器 ${config.API_BASE} 不可达(${elapsed}ms)，将跳过网络请求。`)
      }
    } catch (e) {
      config.serverUnreachable = true
    }
  },

  /** 重新检测服务器（可用于恢复网络后手动触发） */
  async retryServerCheck() {
    config.serverUnreachable = false
    await this.ensureServerReachable()
    return !config.serverUnreachable
  },

  restoreSession() {
    const storedUserId = Number(wx.getStorageSync('userId') || 0)
    const storedUserInfo = wx.getStorageSync('userInfo') || null
    const isLoggedIn = !!wx.getStorageSync('isLoggedIn') && storedUserId > 0 && !!storedUserInfo

    if (!isLoggedIn) {
      this.clearUserSession(false)
      return
    }

    const rawAvatarUrl = (storedUserInfo && (storedUserInfo.avatar_url || storedUserInfo.avatarUrl)) || ''
    const avatarUrl = this.resolveAvatarUrl(rawAvatarUrl)
    this.globalData.userId = storedUserId
    this.globalData.isLoggedIn = true
    this.globalData.avatarUrl = avatarUrl
    this.globalData.userInfo = {
      ...storedUserInfo,
      id: storedUserId,
      avatar_url: rawAvatarUrl,
      avatarUrl
    }
  },

  isLoggedIn() {
    return !!this.globalData.isLoggedIn && Number(this.globalData.userId || 0) > 0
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
    if (!Number.isFinite(resolvedUserId) || resolvedUserId <= 0) {
      return null
    }

    const rawAvatarUrl = (user && (user.avatar_url || user.avatarUrl)) || ''
    const avatarUrl = this.resolveAvatarUrl(rawAvatarUrl)
    const normalizedUser = {
      ...(this.globalData.userInfo || {}),
      ...(user || {}),
      id: resolvedUserId,
      avatar_url: rawAvatarUrl,
      avatarUrl
    }

    this.globalData.userId = resolvedUserId
    this.globalData.isLoggedIn = true
    this.globalData.avatarUrl = avatarUrl
    this.globalData.userInfo = normalizedUser

    if (options.persist !== false) {
      wx.setStorageSync('userId', resolvedUserId)
      wx.setStorageSync('userInfo', normalizedUser)
      wx.setStorageSync('isLoggedIn', true)
    }

    return normalizedUser
  },

  clearUserSession(persist = true) {
    this.globalData.userId = 0
    this.globalData.isLoggedIn = false
    this.globalData.userInfo = null
    this.globalData.avatarUrl = this.globalData.defaultAvatar

    if (persist) {
      wx.removeStorageSync('userId')
      wx.removeStorageSync('userInfo')
      wx.removeStorageSync('isLoggedIn')
    }
  },

  clearLocalCache() {
    wx.removeStorageSync('exerciseHistory')
    wx.removeStorageSync('todayStats')
    wx.removeStorageSync('userSettings')
  },

  logout(options = {}) {
    const { persist = true } = options
    this.clearUserSession(persist)
    this.clearLocalCache()
  },

  async loadUserProfile(force = false) {
    // 如果服务器不可达，直接跳过
    if (config.serverUnreachable) {
      return null
    }

    const targetUserId = Number(this.globalData.userId || wx.getStorageSync('userId') || 0)
    if ((!this.globalData.isLoggedIn && !force) || targetUserId <= 0) {
      return null
    }

    try {
      const res = await API.getUserProfile(targetUserId)
      const user = (res && res.user) || null
      if (!user || !user.id) {
        return null
      }
      return this.applyUserSession(user)
    } catch (e) {
      // 如果是网络超时，标记服务器不可达
      if (e && (e.code === 'NETWORK_TIMEOUT' || e.code === 'NETWORK_UNREACHABLE')) {
        config.serverUnreachable = true
      }
      return null
    }
  },

  async trackUsage(payload = {}) {
    if (!config.enableUsageTracking || config.serverUnreachable) {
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
    isLoggedIn: false,
    userInfo: null,
    avatarUrl: '/images/icons/default.png',
    defaultAvatar: '/images/icons/default.png',
    currentExercise: 'squat',
    exerciseTypes: exerciseOptions,
    lastUsageKey: '',
    lastUsageTime: 0
  }
})
