const config = require('../utils/config.js')
const session = require('./session.js')
const { trackAppUsage } = require('../services/usage.js')

const USAGE_DEBOUNCE_MS = 800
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

let lastUsageKey = ''
let lastUsageTime = 0
let trackingInstalled = false

function shouldTrackActionMethod(name) {
  if (!name || LIFECYCLE_METHODS.has(name) || /Input$/i.test(name)) return false
  return /^(on[A-Z]|handle[A-Z]|goTo[A-Z]|open[A-Z]|choose[A-Z]|send[A-Z]|request[A-Z])/.test(name)
}

async function trackUsage(payload = {}) {
  if (!config.enableUsageTracking || !session.isLoggedIn()) return false

  const eventType = String(payload.eventType || payload.event_type || 'page_view').trim() || 'page_view'
  const eventName = String(payload.eventName || payload.event_name || payload.pagePath || payload.page_path || eventType).trim() || 'unknown'
  const pagePath = String(payload.pagePath || payload.page_path || '').trim()
  const dedupeEnabled = payload.dedupe !== false
  const key = `${eventType}::${eventName}::${pagePath}`
  const now = Date.now()

  if (dedupeEnabled && lastUsageKey === key && now - lastUsageTime < USAGE_DEBOUNCE_MS) {
    return false
  }

  lastUsageKey = key
  lastUsageTime = now

  try {
    await trackAppUsage({
      user_id: session.getUserId(),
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
  return trackUsage({
    eventType: 'page_view',
    eventName: route || 'page_view',
    pagePath: route || ''
  })
}

function installPageTracking() {
  if (trackingInstalled || typeof Page !== 'function') return
  trackingInstalled = true

  const OriginalPage = Page
  Page = function wrapPage(pageConfig = {}) {
    Object.keys(pageConfig).forEach((name) => {
      if (typeof pageConfig[name] !== 'function' || !shouldTrackActionMethod(name)) return
      const originalMethod = pageConfig[name]
      pageConfig[name] = function trackedAction(...args) {
        try {
          void Promise.resolve(trackUsage({
            eventType: 'tap',
            eventName: name,
            pagePath: this.route || '',
            extra: { route: this.route || '' }
          })).catch(() => {})
        } catch (error) {}
        return originalMethod.apply(this, args)
      }
    })

    const originalOnShow = pageConfig.onShow
    pageConfig.onShow = function onShowWithTracking(...args) {
      try {
        void Promise.resolve(trackPageView(this.route || '')).catch(() => {})
      } catch (error) {}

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
