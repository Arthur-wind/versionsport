const { accountLogin, wechatLogin, sendPasswordResetCode, confirmPasswordReset } = require('../../services/auth.js')
const config = require('../../utils/config.js')
const { checkWechatAvailability, requestLoginCode } = require('../../utils/wechat-auth.js')
const { showError } = require('../../core/ui.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')
const { authIntent, finishAuth } = require('../../utils/auth-return.js')

const MOBILE = /^1[3-9][0-9]{9}$/
const EMPTY_RESET = {
  resetPhone: '', resetCode: '', newPassword: '', repeatPassword: '',
  resetNotice: '', resetError: '', sending: false, remaining: 0
}

Page({
  data: {
    ...EMPTY_RESET,
    resetting: false,
    text: {
      back: '返回',
      title: '选择登录方式',
      desc: '登录后同步训练记录',
      wechatTab: '微信登录',
      accountTab: '账号密码',
      wechatCardDesc: '首次使用可在下一步确认昵称，创建账户。',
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
    this.returnTo = authIntent(options.returnTo)
    const systemInfo = wx.getSystemInfoSync()
    this.setData({
      statusBarHeight: systemInfo.statusBarHeight || 20,
      sessionExpired: options.reason === 'expired'
    })
  },

  onShow() {
    this.hidden = false
    if (this.data.resetting) return this.syncCooldown()
    if (this.data.activeMode === 'wechat' && !this.data.submitting) return this.refreshWechat()
  },

  onHide() {
    this.hidden = true
    clearTimeout(this.smsTimer)
  },

  onUnload() {
    this.closed = true
    clearTimeout(this.smsTimer)
  },

  refreshWechat() {
    return checkWechatAvailability(this)
  },

  goBack() {
    if (this.data.resetting) {
      if (!this.data.submitting && !this.data.sending) this.closeReset()
      return
    }
    if (getCurrentPages().length > 1) {
      wx.navigateBack()
      return
    }
    openRootPage(ROOT_ROUTES.profile)
  },

  goRegister() {
    if (this.data.resetting) return
    const mode = this.data.activeMode === 'wechat' && this.data.wechatReady ? 'wechat' : 'account'
    const url = `/pages/auth/auth?mode=${mode}`
    // 有后续任务时替换登录页，避免注册完成后按返回又看到登录。
    if (this.returnTo) return wx.redirectTo({ url: url + '&returnTo=' + this.returnTo })
    wx.navigateTo({ url })
  },

  switchMode(e) {
    if (this.data.submitting || this.data.resetting) return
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

  openReset() {
    if (this.data.submitting || this.data.resetting || this.data.activeMode !== 'account') return
    const account = this.data.account.trim()
    this.setData({ ...EMPTY_RESET, resetting: true, password: '', resetPhone: MOBILE.test(account) ? account : '' })
    this.syncCooldown()
  },

  closeReset() {
    clearTimeout(this.smsTimer)
    this.setData({ ...EMPTY_RESET, resetting: false, activeMode: 'account', password: '' })
  },

  onResetInput(e) {
    if (!this.data.resetting || this.data.submitting || this.data.sending) return
    const field = e.currentTarget.dataset.field
    if (!['resetPhone', 'resetCode', 'newPassword', 'repeatPassword'].includes(field)) return
    const value = String(e.detail.value || '')
    if (field === 'resetPhone' && value !== this.data.resetPhone) {
      this.setData({ ...EMPTY_RESET, resetPhone: value, remaining: this.data.remaining })
      return
    }
    this.setData({ [field]: value, resetError: '' })
  },

  // 短信倒计时按截止时刻重算，切到短信应用或暂时返回登录页不会重置冷却。
  syncCooldown() {
    clearTimeout(this.smsTimer)
    if (this.closed || this.hidden || !this.data.resetting) return
    const remaining = Math.max(0, Math.ceil(((this.smsUntil || 0) - Date.now()) / 1000))
    if (remaining !== this.data.remaining) this.setData({ remaining })
    if (remaining) this.smsTimer = setTimeout(() => this.syncCooldown(), 1000)
  },

  startCooldown(seconds) {
    this.smsUntil = Date.now() + (Number.isInteger(seconds) && seconds > 0 ? seconds : 60) * 1000
    this.syncCooldown()
  },

  resetFailure(error, fallback) {
    // 不直接展示匿名接口的原始响应，避免泄露账号状态或短信服务商错误。
    if (error.statusCode === 429) {
      const detail = error.response && error.response.detail
      this.startCooldown(detail && detail.retry_after)
      return this.setData({ resetError: '操作过于频繁，请稍后再试。' })
    }
    if (error.code === 'SMS_INVALID_CODE') {
      return this.setData({ resetCode: '', resetError: '验证码无效或已过期，请检查手机号和验证码。' })
    }
    if (error.code === 'SMS_UNAVAILABLE') {
      return this.setData({ resetError: '短信服务暂不可用，请稍后重试。' })
    }
    if (error.requestUrl || error.code === 'SERVER_NOT_CONFIGURED') return showError(error, fallback)
    this.setData({ resetError: fallback })
  },

  async sendResetCode() {
    const { resetting, sending, submitting, resetPhone } = this.data
    if (!resetting || sending || submitting || Date.now() < (this.smsUntil || 0)) return
    if (!MOBILE.test(resetPhone)) return this.setData({ resetError: '请输入正确的 11 位手机号' })
    this.setData({ sending: true, resetError: '', resetNotice: '' })
    try {
      const result = await sendPasswordResetCode(resetPhone)
      if (this.closed) return
      if (!result || result.success !== true) return this.setData({ resetError: '暂时无法发送验证码，请稍后重试。' })
      this.startCooldown(result.retry_after)
      this.setData({ resetCode: '', resetNotice: '若该手机号已验证，将收到短信验证码，5 分钟内有效。' })
    } catch (error) {
      if (!this.closed) this.resetFailure(error, '暂时无法发送验证码，请稍后重试。')
    } finally {
      if (!this.closed) this.setData({ sending: false })
    }
  },

  async submitReset() {
    const { resetting, sending, submitting, resetPhone, resetCode, newPassword, repeatPassword } = this.data
    if (!resetting || sending || submitting) return
    if (!MOBILE.test(resetPhone)) return this.setData({ resetError: '请输入正确的 11 位手机号' })
    if (!/^[0-9]{6}$/.test(resetCode)) return this.setData({ resetError: '请输入 6 位短信验证码' })
    if (!newPassword.trim() || newPassword.length < 6 || newPassword.length > 32) {
      return this.setData({ resetError: '新密码需为 6 至 32 位，不能全是空格' })
    }
    if (newPassword !== repeatPassword) return this.setData({ resetError: '两次输入的密码不一致' })
    this.setData({ submitting: true, resetError: '' })
    try {
      const result = await confirmPasswordReset(resetPhone, resetCode, newPassword)
      if (this.closed) return
      if (!result || result.success !== true) return this.setData({ resetError: '密码重置失败，请稍后重试。' })
      this.closeReset()
      this.setData({ account: '', sessionExpired: false })
      wx.showToast({ title: '密码已重置，请登录', icon: 'none' })
    } catch (error) {
      if (!this.closed) this.resetFailure(error, '密码重置失败，请稍后重试。')
    } finally {
      if (!this.closed) this.setData({ submitting: false })
    }
  },

  async onWechatLogin() {
    if (this.data.submitting || this.data.activeMode !== 'wechat') return

    this.setData({ submitting: true })
    try {
      if (!(await this.refreshWechat()) || this.closed) return
      const code = await requestLoginCode()
      if (this.closed) return
      const response = await wechatLogin({ code })
      if (!this.closed) await this.finalizeLogin(response)
    } catch (error) {
      if (this.closed) return
      if (error.code === 'WECHAT_ACCOUNT_NOT_REGISTERED') {
        this.goRegister()
      } else {
        showError(error, this.data.text.loginFailed)
      }
    } finally {
      if (!this.closed) this.setData({ submitting: false })
    }
  },

  async onAccountLogin() {
    if (this.data.submitting || this.data.resetting) return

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
      if (!this.closed) await this.finalizeLogin(response)
    } catch (error) {
      if (!this.closed) showError(error, this.data.text.loginFailed)
    } finally {
      if (!this.closed) this.setData({ submitting: false })
    }
  },

  async finalizeLogin(response) {
    if (!getApp().startUserSession(response)) {
      const error = new Error((response && response.message) || this.data.text.loginFailed)
      error.code = response && response.code
      throw error
    }

    wx.showToast({ title: this.data.text.loginSuccess, icon: 'success' })
    finishAuth(this.returnTo)
  }
})
