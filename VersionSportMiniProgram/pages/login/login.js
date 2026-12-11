const API = require('../../utils/api.js')
const { requestLoginCode, showUserError } = require('../../utils/wechat-auth.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')

Page({
  data: {
    text: {
      back: '返回',
      title: '选择登录方式',
      // desc: '支持微信登录和账号密码登录',
      wechatTab: '微信登录',
      accountTab: '账号密码',
      // wechatHint: '使用微信账号快速登录已绑定的运动账户。',
      // accountHint: '输入用户名、邮箱或手机号以及密码登录。',
      wechatCardTitle: '微信快捷登录',
      wechatCardDesc: '如果你已经通过微信注册，点击下方按钮即可直接登录。',
      accountLabel: '账号',
      accountPlaceholder: '输入用户名、邮箱或手机号',
      passwordLabel: '密码',
      passwordPlaceholder: '输入登录密码',
      wechatSubmit: '微信登录',
      accountSubmit: '账号密码登录',
      footer: '登录后同步训练记录，数据不再丢失。',
      noAccount: '还没有账号？',
      goRegister: '去注册',
      accountRequired: '请输入账号',
      passwordRequired: '请输入密码',
      loginFailed: '登录失败',
      loginSuccess: '登录成功'
    },
    statusBarHeight: 20,
    activeMode: 'wechat',
    submitting: false,
    account: '',
    password: ''
  },

  onLoad() {
    const systemInfo = wx.getSystemInfoSync()
    this.setData({ statusBarHeight: systemInfo.statusBarHeight || 20 })
  },

  goBack() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack()
      return
    }
    openRootPage(ROOT_ROUTES.profile)
  },

  goRegister() {
    wx.navigateTo({ url: `/pages/auth/auth?mode=${this.data.activeMode}` })
  },

  finishAfterSuccess() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack()
      return
    }
    openRootPage(ROOT_ROUTES.profile)
  },

  switchMode(e) {
    const activeMode = e.currentTarget.dataset.mode
    if (!activeMode || activeMode === this.data.activeMode) return
    this.setData({ activeMode })
  },

  onAccountInput(e) {
    this.setData({ account: String(e.detail.value || '').slice(0, 60) })
  },

  onPasswordInput(e) {
    this.setData({ password: String(e.detail.value || '').slice(0, 32) })
  },

  async onWechatLogin() {
    if (this.data.submitting) return

    this.setData({ submitting: true })
    try {
      const code = await requestLoginCode()
      const response = await API.wechatLogin({ code })
      await this.finalizeLogin(response)
    } catch (error) {
      showUserError(error, this.data.text.loginFailed)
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
      const response = await API.accountLogin({ account, password })
      await this.finalizeLogin(response)
    } catch (error) {
      showUserError(error, this.data.text.loginFailed)
    } finally {
      this.setData({ submitting: false })
    }
  },

  async finalizeLogin(response) {
    const user = (response && response.user) || null
    if (!user || !user.id) {
      throw new Error((response && response.message) || this.data.text.loginFailed)
    }

    getApp().applyUserSession(user)
    wx.showToast({ title: this.data.text.loginSuccess, icon: 'success' })
    setTimeout(() => this.finishAfterSuccess(), 500)
  }
})
