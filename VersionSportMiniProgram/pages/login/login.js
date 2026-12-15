const { accountLogin, wechatLogin } = require('../../services/auth.js')
const config = require('../../utils/config.js')
const { checkWechatAvailability, requestLoginCode } = require('../../utils/wechat-auth.js')
const { showError } = require('../../core/ui.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')

Page({
  data: {
    text: {
      back: '返回',
      title: '选择登录方式',
      desc: '登录后同步训练记录',
      wechatTab: '微信登录',
      accountTab: '账号密码',
      wechatCardDesc: '已通过微信注册的用户可直接登录。',
      accountLabel: '账号',
      accountPlaceholder: '输入用户名、邮箱或手机号',
      passwordLabel: '密码',
      passwordPlaceholder: '输入登录密码',
      wechatSubmit: '微信登录',
      accountSubmit: '登录',
      noAccount: '还没有账号？',
      goRegister: '去注册',
      accountRequired: '请输入账号',
      passwordRequired: '请输入密码',
      loginFailed: '登录失败',
      loginSuccess: '登录成功'
    },
    statusBarHeight: 20,
    activeMode: config.useLocalDev ? 'account' : 'wechat',
    wechatReady: false,
    checkingWechat: false,
    wechatNotice: '',
    sessionExpired: false,
    submitting: false,
    account: '',
    password: ''
  },

  onLoad(options = {}) {
    const systemInfo = wx.getSystemInfoSync()
    this.setData({
      statusBarHeight: systemInfo.statusBarHeight || 20,
      sessionExpired: options.reason === 'expired'
    })
  },

  onShow() {
    if (this.data.activeMode === 'wechat') return this.refreshWechat()
  },

  refreshWechat() {
    return checkWechatAvailability(this)
  },

  goBack() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack()
      return
    }
    openRootPage(ROOT_ROUTES.profile)
  },

  goRegister() {
    const mode = this.data.activeMode === 'wechat' && this.data.wechatReady ? 'wechat' : 'account'
    wx.navigateTo({ url: `/pages/auth/auth?mode=${mode}` })
  },

  finishAfterSuccess() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack()
      return
    }
    openRootPage(ROOT_ROUTES.profile)
  },

  switchMode(e) {
    if (this.data.submitting) return
    const activeMode = e.currentTarget.dataset.mode
    if (!activeMode || activeMode === this.data.activeMode) return
    this.setData({ activeMode })
    if (activeMode === 'wechat') return this.refreshWechat()
  },

  onAccountInput(e) {
    this.setData({ account: String(e.detail.value || '').slice(0, 60) })
  },

  onPasswordInput(e) {
    this.setData({ password: String(e.detail.value || '').slice(0, 32) })
  },

  async onWechatLogin() {
    if (this.data.submitting || this.data.activeMode !== 'wechat') return

    this.setData({ submitting: true })
    try {
      if (!(await this.refreshWechat())) return
      const code = await requestLoginCode()
      const response = await wechatLogin({ code })
      await this.finalizeLogin(response)
    } catch (error) {
      if (error.code === 'WECHAT_ACCOUNT_NOT_REGISTERED') {
        wx.showModal({
          title: '首次使用微信登录',
          content: '填写资料后即可创建运动账户。',
          confirmText: '去注册',
          success: (res) => {
            if (res.confirm) wx.navigateTo({ url: '/pages/auth/auth?mode=wechat' })
          }
        })
      } else {
        showError(error, this.data.text.loginFailed)
      }
    } finally {
      this.setData({ submitting: false })
    }
  },

  async onAccountLogin() {
    if (this.data.submitting) return

    const account = String(this.data.account || '').trim()
    const password = String(this.data.password || '')
    if (!account) {
      wx.showToast({ title: this.data.text.accountRequired, icon: 'none' })
      return
    }
    if (!password) {
      wx.showToast({ title: this.data.text.passwordRequired, icon: 'none' })
      return
    }

    this.setData({ submitting: true })
    try {
      const response = await accountLogin({ account, password })
      await this.finalizeLogin(response)
    } catch (error) {
      showError(error, this.data.text.loginFailed)
    } finally {
      this.setData({ submitting: false })
    }
  },

  async finalizeLogin(response) {
    if (!getApp().startUserSession(response)) {
      const error = new Error((response && response.message) || this.data.text.loginFailed)
      error.code = response && response.code
      throw error
    }

    wx.showToast({ title: this.data.text.loginSuccess, icon: 'success' })
    this.finishAfterSuccess()
  }
})
