const { activateVipMembership, getVipOverview } = require('../../services/vip.js')
const session = require('../../core/session.js')
const { openRootPage, ROOT_ROUTES } = require('../../utils/root-nav.js')

// 权益内容和顺序由服务端决定，新增权益使用通用图标。
const benefitIcons = new Map([
  ['个性化减脂计划', 'calendar'], ['每周减脂报告', 'history'],
  ['无限次教练提问', 'chat'], ['专属教练绑定', 'person'],
  ['图片视频详细分析', 'media'], ['实时动作指导', 'sport']
])

function resolveRoleText(role) {
  if (role === 'coach') return '教练'
  if (role === 'admin') return '管理员'
  if (role === 'vip') return '会员'
  return '普通用户'
}

const initialOverview = {
  loading: true, error: '', user: null, benefits: [], roleText: '',
  coinBalance: 0, vipOpenCost: 0, missingCoins: 0, progress: 0,
  canActivate: false, alreadyVip: false, isCoach: false, isAdmin: false
}

Page({
  data: { ...initialOverview, activating: false },

  onShow() {
    if (!this.data.activating) return this.loadOverview()
  },

  openHome() {
    openRootPage(ROOT_ROUTES.index)
  },

  async loadOverview() {
    const token = session.getToken()
    if (this.fetchingOverview && this.fetchingOverview === token) return
    const app = getApp()
    this.setData({ ...initialOverview })
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      setTimeout(() => wx.navigateTo({ url: '/pages/login/login' }), 300)
      return
    }

    this.fetchingOverview = token
    try {
      const response = await getVipOverview(app.globalData.userId)
      if (!session.isTokenCurrent(token)) return
      const user = (response && response.user) || null
      if (!user || Number(user.id) !== session.getUserId() || response.success === false) {
        throw new Error('未能读取当前账号的会员信息')
      }
      const sessionUser = app.applyUserSession(user) || user
      const coinBalance = Number(sessionUser.coin_balance || 0)
      const vipOpenCost = Number(response.vip_open_cost || 0)
      this.setData({
        user: sessionUser,
        benefits: (response.benefits || []).map(item => ({ ...item, icon: benefitIcons.get(item.title) || 'badge' })),
        roleText: resolveRoleText(sessionUser.role),
        coinBalance, vipOpenCost,
        progress: vipOpenCost > 0 ? Math.max(0, Math.min(100, 100 * coinBalance / vipOpenCost)) : 0,
        missingCoins: Number(response.missing_coins || 0),
        canActivate: !!response.can_activate,
        alreadyVip: !!response.already_vip,
        isCoach: !!response.is_coach,
        isAdmin: !!response.is_admin
      })
    } catch (error) {
      if (session.isTokenCurrent(token)) this.setData({ error: (error && error.message) || '未能读取会员信息' })
    } finally {
      if (this.fetchingOverview === token) this.fetchingOverview = null
      if (session.isTokenCurrent(token)) this.setData({ loading: false })
    }
  },

  async handleActivate() {
    const { loading, activating, alreadyVip, isCoach, isAdmin, canActivate } = this.data
    if (loading || activating || alreadyVip || isCoach || isAdmin || !canActivate) return

    const userId = Number((this.data.user && this.data.user.id) || 0)
    const token = session.getToken()
    if (!token || !userId || userId !== session.getUserId()) return

    this.setData({ activating: true })
    try {
      const confirmed = await new Promise((resolve) => {
        wx.showModal({
          title: '开通 VIP',
          content: `确认使用 ${this.data.vipOpenCost} 金币开通 VIP 吗？`,
          confirmColor: '#175744',
          success: (res) => resolve(!!res.confirm),
          fail: () => resolve(false)
        })
      })
      if (!confirmed || !session.isTokenCurrent(token)) return

      const response = await activateVipMembership({ user_id: userId })
      if (!session.isTokenCurrent(token)) return
      if (!response || !response.success) throw new Error((response && response.message) || '开通失败')
      if (response.user && Number(response.user.id) === userId) getApp().applyUserSession(response.user)
      wx.showToast({ title: response.message || 'VIP 开通成功', icon: 'success' })
      await this.loadOverview()
    } catch (error) {
      if (session.isTokenCurrent(token)) wx.showToast({ title: (error && error.message) || '开通失败', icon: 'none' })
    } finally {
      this.setData({ activating: false })
    }
  }
})
