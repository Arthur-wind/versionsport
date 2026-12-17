const { accountRegister, wechatRegister } = require('../../services/auth.js')
const { uploadUserAvatar } = require('../../services/user.js')
const { checkWechatAvailability, requestLoginCode } = require('../../utils/wechat-auth.js')
const { showError } = require('../../core/ui.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')
const { authIntent, finishAuth } = require('../../utils/auth-return.js')
const session = require('../../core/session.js')

function suggestedName() {
  return '运动伙伴' + Math.random().toString(36).slice(2, 9)
}

const registrationErrors = new Map([
  ['Username already registered', '用户名已被使用，请换一个'],
  ['Phone number already registered', '该手机号已注册，请直接登录'],
  ['WeChat account already registered. Please log in directly', '此微信已注册，请直接登录'],
  ['Account registration failed', '注册失败，请稍后再试'],
  ['WeChat quick registration failed', '微信注册失败，请稍后再试']
])

Page({
  data: {
    statusBarHeight: 20,
    activeMode: 'wechat',
    wechatReady: false,
    checkingWechat: false,
    wechatNotice: '',
    supportsChooseAvatar: false,
    supportsNicknameInput: false,
    submitting: false,
    expanded: false,
    localAvatarPath: '',
    username: '',
    phone: '',
    password: '',
    confirmPassword: ''
  },

  onLoad(options = {}) {
    const activeMode = options.mode === 'account' ? 'account' : 'wechat'
    this.returnTo = authIntent(options.returnTo)
    this.setData({
      statusBarHeight: wx.getSystemInfoSync().statusBarHeight || 20,
      activeMode,
      username: activeMode === 'wechat' ? suggestedName() : '',
      supportsChooseAvatar: !!(wx.canIUse && wx.canIUse('button.open-type.chooseAvatar')),
      supportsNicknameInput: !!(wx.canIUse && wx.canIUse('input.type.nickname'))
    })
  },

  onShow() {
    if (this.data.activeMode === 'wechat' && !this.data.submitting) return this.refreshWechat()
  },

  onUnload() {
    this.closed = true
  },

  refreshWechat() {
    return checkWechatAvailability(this)
  },

  goBack() {
    if (getCurrentPages().length > 1) return wx.navigateBack()
    openRootPage(ROOT_ROUTES.profile)
  },

  goLogin() {
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    if (previous && previous.route === 'pages/login/login') return wx.navigateBack()
    wx.redirectTo({ url: '/pages/login/login' + (this.returnTo ? '?returnTo=' + this.returnTo : '') })
  },

  switchMode(e) {
    const activeMode = e.currentTarget.dataset.mode
    if (this.data.submitting || !['account', 'wechat'].includes(activeMode) || activeMode === this.data.activeMode) return
    this.setData({
      activeMode, expanded: false, phone: '', localAvatarPath: '', password: '', confirmPassword: '',
      username: activeMode === 'wechat' ? suggestedName() : ''
    })
    if (activeMode === 'wechat') return this.refreshWechat()
  },

  toggleOptions() {
    if (!this.data.expanded) return this.setData({ expanded: true })
    const reset = { expanded: false, phone: '', localAvatarPath: '' }
    if (this.data.activeMode === 'wechat') Object.assign(reset, { password: '', confirmPassword: '' })
    this.setData(reset)
  },

  applySelectedAvatar(filePath) {
    if (this.closed) return
    if (!filePath) return wx.showToast({ title: '未获取到头像', icon: 'none' })
    this.setData({ localAvatarPath: filePath })
  },

  chooseAvatar() {
    wx.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => this.applySelectedAvatar(res.tempFilePaths && res.tempFilePaths[0])
    })
  },

  onChooseAvatar(e) {
    this.applySelectedAvatar(e.detail.avatarUrl)
  },

  onFieldInput(e) {
    const field = e.currentTarget.dataset.field
    if (!['username', 'phone', 'password', 'confirmPassword'].includes(field)) return
    this.setData({ [field]: String(e.detail.value || '') })
  },

  async onRegisterSubmit(e = {}) {
    if (this.data.submitting) return
    const wechat = this.data.activeMode === 'wechat'
    const fields = (e.detail && e.detail.value) || {}
    const username = String(typeof fields.nickname === 'string' ? fields.nickname : this.data.username).trim()
    const phone = this.data.phone.trim()
    const password = this.data.password.trim()
    const confirmPassword = this.data.confirmPassword.trim()
    const warn = title => wx.showToast({ title, icon: 'none' })
    if (!username) return warn(wechat ? '请填写昵称' : '请输入用户名')
    if (!/^[0-9A-Za-z_\-\u4e00-\u9fff ]{1,30}$/.test(username)) return warn('请使用中文、字母、数字、空格、- 或 _')
    if (phone && !/^1\d{10}$/.test(phone)) return warn('请输入正确的 11 位手机号')
    if (!wechat || password || confirmPassword) {
      if (password.length < 6) return warn('密码至少 6 位')
      if (password !== confirmPassword) return warn('两次输入的密码不一致')
    }

    // 身体数据只在资料编辑页由本人补充，不随注册写入默认值。
    const payload = { username: username.replace(/ +/g, ' ') }
    if (phone) payload.phone = phone
    if (password) payload.password = password
    this.setData({ submitting: true, username: payload.username })
    try {
      if (wechat) {
        if (!(await this.refreshWechat()) || this.closed) return
        payload.code = await requestLoginCode()
        if (this.closed) return
      }
      const response = await (wechat ? wechatRegister(payload) : accountRegister(payload))
      if (!this.closed) await this.finalizeRegister(response)
    } catch (error) {
      if (this.closed) return
      if (registrationErrors.has(error.message)) warn(registrationErrors.get(error.message))
      else showError(error, '注册失败')
    } finally {
      if (!this.closed) this.setData({ submitting: false })
    }
  },

  async finalizeRegister(response) {
    const app = getApp()
    const user = app.startUserSession(response)
    if (!user) throw new Error((response && response.message) || '注册失败')
    const token = session.getToken()
    const current = () => !this.closed && session.isTokenCurrent(token) && session.getUserId() === user.id

    if (this.data.localAvatarPath) {
      try {
        const result = await uploadUserAvatar(user.id, this.data.localAvatarPath)
        if (!current()) return
        if (!result || result.success === false || !result.user || Number(result.user.id) !== user.id || !result.user.avatar_url) {
          throw new Error('头像上传失败')
        }
        app.applyUserSession(result.user)
      } catch (error) {
        if (!current()) return
        wx.showModal({
          title: '注册成功',
          content: '账号已创建。你可以稍后在个人资料页重新上传头像。',
          showCancel: false,
          success: () => { if (current()) finishAuth(this.returnTo) }
        })
        return
      }
    }
    wx.showToast({ title: '注册成功', icon: 'success' })
    finishAuth(this.returnTo)
  }
})
