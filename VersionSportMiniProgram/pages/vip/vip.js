const { activateVipMembership, getVipOverview } = require('../../services/vip.js')

function resolveRoleText(role) {
  if (role === 'coach') return '教练'
  if (role === 'admin') return '管理员'
  if (role === 'vip') return '会员'
  return '普通用户'
}

Page({
  data: {
    text: {
      title: 'VIP入口',
      desc: '',
      currentRole: '当前身份',
      coinLabel: '当前金币',
      costLabel: '开通价格',
      benefitTitle: 'VIP权益',
      activateConfirmTitle: '开通 VIP',
      activateConfirmTemplate: '确认使用 {cost} 金币开通 VIP 吗？',
      activateSuccess: 'VIP开通成功',
      alreadyVip: '已开通 VIP',
      coachHold: '教练身份无需开通',
      coinShortage: '金币不足',
      openNow: '立即开通 VIP',
      loading: '正在加载 VIP 信息...',
      loginRequired: '请先登录'
    },
    loading: true,
    activating: false,
    user: null,
    benefits: [],
    roleText: '--',
    coinBalance: 0,
    vipOpenCost: 0,
    missingCoins: 0,
    canActivate: false,
    alreadyVip: false,
    isCoach: false,
    isAdmin: false,
    actionText: '开通 VIP',
    statusText: ''
  },

  onShow() {
    if (!this.data.activating) this.loadOverview()
  },

  buildActionState(payload = {}) {
    if (payload.isAdmin) {
      return {
        actionText: '管理员无需开通',
        statusText: '管理员账号无需开通 VIP。'
      }
    }
    if (payload.isCoach) {
      return {
        actionText: this.data.text.coachHold,
        statusText: this.data.text.coachHold
      }
    }
    if (payload.alreadyVip) {
      return {
        actionText: this.data.text.alreadyVip,
        statusText: this.data.text.alreadyVip
      }
    }
    if (payload.canActivate) {
      return {
        actionText: this.data.text.openNow,
        statusText: `可使用 ${payload.vipOpenCost} 金币开通 VIP。`
      }
    }
    return {
      actionText: this.data.text.coinShortage,
      statusText: ''
    }
  },

  async loadOverview() {
    if (this.fetchingOverview) return
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      wx.showToast({ title: this.data.text.loginRequired, icon: 'none' })
      setTimeout(() => wx.navigateTo({ url: '/pages/login/login' }), 300)
      return
    }

    this.fetchingOverview = true
    this.setData({ loading: true })
    try {
      const response = await getVipOverview(app.globalData.userId)
      const user = (response && response.user) || null
      const sessionUser = user ? (app.applyUserSession(user) || user) : null
      const overview = {
        user: sessionUser,
        benefits: response.benefits || [],
        roleText: resolveRoleText(sessionUser && sessionUser.role),
        coinBalance: Number((sessionUser && sessionUser.coin_balance) || 0),
        vipOpenCost: Number(response.vip_open_cost || 0),
        missingCoins: Number(response.missing_coins || 0),
        canActivate: !!response.can_activate,
        alreadyVip: !!response.already_vip,
        isCoach: !!response.is_coach,
        isAdmin: !!response.is_admin
      }
      this.setData({ ...overview, ...this.buildActionState(overview) })
    } catch (error) {
      wx.showToast({ title: (error && error.message) || '加载失败', icon: 'none' })
    } finally {
      this.fetchingOverview = false
      this.setData({ loading: false })
    }
  },

  async handleActivate() {
    if (this.data.loading || this.data.activating) return
    if (this.data.alreadyVip) {
      wx.showToast({ title: this.data.text.alreadyVip, icon: 'none' })
      return
    }
    if (this.data.isAdmin) {
      wx.showToast({ title: '管理员无需开通', icon: 'none' })
      return
    }
    if (this.data.isCoach) {
      wx.showToast({ title: this.data.text.coachHold, icon: 'none' })
      return
    }
    if (!this.data.canActivate) {
      wx.showToast({ title: this.data.text.coinShortage, icon: 'none' })
      return
    }

    const userId = Number((this.data.user && this.data.user.id) || 0)
    if (!userId) return

    this.setData({ activating: true })
    try {
      const confirmed = await new Promise((resolve) => {
        wx.showModal({
          title: this.data.text.activateConfirmTitle,
          content: this.data.text.activateConfirmTemplate.replace('{cost}', this.data.vipOpenCost),
          success: (res) => resolve(!!res.confirm),
          fail: () => resolve(false)
        })
      })
      if (!confirmed) return

      const response = await activateVipMembership({ user_id: userId })
      const user = (response && response.user) || null
      if (user) {
        getApp().applyUserSession(user)
      }
      wx.showToast({ title: response.message || this.data.text.activateSuccess, icon: 'success' })
      await this.loadOverview()
    } catch (error) {
      wx.showToast({ title: (error && error.message) || '开通失败', icon: 'none' })
    } finally {
      this.setData({ activating: false })
    }
  }
})
