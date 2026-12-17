const session = require('../core/session.js')
const { getVipOverview } = require('../services/vip.js')

// 每次回到页面重新核对服务端权益。页面隐藏后，旧请求和确认框立即失效。
function vipAccess(reset, defaults) {
  return {
    async onShow() {
      const token = session.getToken()
      const view = this.view = { token }
      this.setData({
        ...reset, ...(token !== this.owner ? defaults : {}),
        access: token ? 'checking' : 'guest', accessError: ''
      })
      this.owner = token
      if (!token) return
      try {
        const result = await getVipOverview(session.getUserId())
        if (!this.current(view)) return
        if (!result || !result.success || typeof result.already_vip !== 'boolean') {
          throw new Error('暂时无法确认会员身份')
        }
        if (!result.already_vip) {
          this.setData({ ...defaults, access: result.is_coach || result.is_admin ? 'restricted' : 'locked' })
          return
        }
        this.setData({ access: 'vip' })
        if (this.onGranted) return this.onGranted()
      } catch (error) {
        if (!this.current(view) || this.accessDenied(error)) return
        this.setData({ access: 'error', accessError: error.message || '会员信息读取失败' })
      }
    },

    onHide() {
      this.view = null
      this.setData({ ...reset, access: 'checking' })
    },

    onUnload() { this.view = null },

    current(view) {
      if (!view || this.view !== view) return false
      if (session.isTokenCurrent(view.token)) return true
      this.view = null
      this.setData({ ...reset, ...defaults, access: 'guest' })
      return false
    },

    accessDenied(error) {
      if (error.statusCode !== 403 && error.statusCode !== 401) return false
      this.view = null
      this.setData({ ...reset, ...defaults, access: error.statusCode === 401 ? 'guest' : 'locked' })
      return true
    },

    retryAccess() { return this.onShow() },
    openLogin() { wx.navigateTo({ url: '/pages/login/login' }) },
    openVip() { wx.navigateTo({ url: '/pages/vip/vip' }) }
  }
}

function isDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ms = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
}

function rangeText(start, end) {
  const sameYear = start.slice(0, 4) === end.slice(0, 4)
  return start.replace(/-/g, '.') + ' – ' + end.slice(sameYear ? 5 : 0).replace(/-/g, '.')
}

module.exports = { vipAccess, isDay, rangeText }
