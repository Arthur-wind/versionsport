const config = require('../utils/config.js')
const session = require('./session.js')
const { hasConsent } = require('../utils/privacy.js')
const { trackAppUsage } = require('../services/usage.js')

const USAGE_DEBOUNCE_MS = 800
const INTERACTION_TYPES = new Set(['tap', 'longpress', 'confirm', 'submit', 'change', 'chooseavatar'])
const LIFECYCLE_METHODS = new Set([
  'onLoad',
  'onShow',
  'onReady',
  'onHide',
  'onUnload',
  'onPullDownRefresh',
  'onReachBottom',
  'onShareAppMessage',
  'onShareTimeline',
  'onPageScroll',
  'onTabItemTap'
])

const recentEvents = new Map()
const handledInteractions = new WeakSet()
let trackingInstalled = false

function shouldTrackActionMethod(name) {
  return Boolean(name && name !== 'noop' && !LIFECYCLE_METHODS.has(name))
}

function routePath(route) {
  return String(route || '').split(/[?#]/, 1)[0].trim()
}

function isDuplicate(key) {
  const now = Date.now()
  for (const [name, time] of recentEvents) {
    if (now < time || now - time >= USAGE_DEBOUNCE_MS) recentEvents.delete(name)
  }
  if (recentEvents.has(key)) return true
  recentEvents.set(key, now)
  return false
}

async function trackUsage(payload = {}) {
  try {
    if (!config.enableUsageTracking || !session.isLoggedIn() || !hasConsent('tracking')) return false
    const userId = session.getUserId()
    if (payload.expectedUserId !== undefined && payload.expectedUserId !== userId) return false
    const eventType = String(payload.eventType || payload.event_type || 'page_view').trim() || 'page_view'
    const pagePath = routePath(payload.pagePath || payload.page_path)
    if (pagePath.replace(/^\//, '') === 'pages/privacy/privacy') return false
    const eventName = String(payload.eventName || payload.event_name || pagePath || eventType).trim() || 'unknown'
    if (payload.dedupe !== false && isDuplicate(`${userId}::${eventType}::${eventName}::${pagePath}`)) return false

    await trackAppUsage({
      user_id: userId,
      event_type: eventType,
      event_name: eventName,
      page_path: pagePath,
      extra: payload.extra || {}
    })
    return true
  } catch (error) {
    return false
  }
}

function trackPageView(route = '') {
  const pagePath = routePath(route)
  return trackUsage({
    eventType: 'page_view',
    eventName: pagePath || 'page_view',
    pagePath
  })
}

function installPageTracking() {
  if (trackingInstalled || typeof Page !== 'function') return
  trackingInstalled = true

  const OriginalPage = Page
  Page = function wrapPage(pageConfig = {}) {
    const manual = new Set(pageConfig.manualUsageActions || [])
    Object.keys(pageConfig).forEach((name) => {
      if (typeof pageConfig[name] !== 'function' || !shouldTrackActionMethod(name) || manual.has(name)) return
      const originalMethod = pageConfig[name]
      pageConfig[name] = function trackedAction(...args) {
        // 仅识别微信交互事件。内部调用和相机、网络回调没有可统计的事件目标。
        const event = args[0]
        if (event && event.currentTarget && INTERACTION_TYPES.has(event.type) && !handledInteractions.has(event)) {
          // 一个表单事件可转交给多个方法。只记录入口，不复制 detail 或 dataset。
          handledInteractions.add(event)
          void trackUsage({ eventType: event.type, eventName: name, pagePath: this.route })
        }
        return originalMethod.apply(this, args)
      }
    })

    const originalOnShow = pageConfig.onShow
    pageConfig.onShow = function onShowWithTracking(...args) {
      void trackPageView(this.route)

      if (typeof originalOnShow === 'function') {
        return originalOnShow.apply(this, args)
      }
      return undefined
    }
    return OriginalPage(pageConfig)
  }
}

module.exports = {
  shouldTrackActionMethod,
  trackUsage,
  trackPageView,
  installPageTracking
}
