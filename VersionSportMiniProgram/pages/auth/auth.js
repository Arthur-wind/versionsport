const { accountRegister, wechatRegister } = require('../../services/auth.js')
const { uploadUserAvatar } = require('../../services/user.js')
const { checkWechatAvailability, requestLoginCode } = require('../../utils/wechat-auth.js')
const { showError } = require('../../core/ui.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')

const GENDER_OPTIONS = ['男', '女']
const HEIGHT_OPTIONS = Array.from({ length: 101 }, (_, index) => 120 + index)
const WEIGHT_OPTIONS = Array.from({ length: 121 }, (_, index) => 30 + index)
const AGE_OPTIONS = Array.from({ length: 76 }, (_, index) => 5 + index)
const PHONE_PATTERN = /^1\d{10}$/

function clampIndex(index, list, fallback) {
  if (index >= 0 && index < list.length) return index
  return fallback
}

function trimValue(value, maxLength = 60) {
  return String(value || '').slice(0, maxLength).trim()
}

Page({
  data: {
    text: {
      back: '返回',
      badge: 'COACH',
      title: '创建你的运动账户',
      wechatTab: '微信注册',
      accountTab: '账号密码注册',
      sectionAccount: '账户信息',
      sectionProfile: '基础资料',
      avatarTitle: '头像与昵称',
      avatarDesc: '可使用微信头像，也可以手动选择本地头像。',
      avatarAction: '选择头像',
      usernameLabel: '用户昵称',
      usernamePlaceholder: '请输入你想展示的昵称',
      usernameRequired: '请填写昵称',
      phoneLabel: '手机号（选填）',
      phonePlaceholder: '请输入 11 位手机号',
      invalidPhone: '请输入正确的 11 位手机号',
      wechatPasswordLabel: '登录密码（可选）',
      accountPasswordLabel: '登录密码',
      passwordPlaceholder: '至少 6 位',
      confirmPasswordLabel: '确认密码',
      confirmPasswordPlaceholder: '再次输入密码',
      passwordTipWechat: '如果不设置密码，后续仍可使用微信登录。',
      passwordTipAccount: '可使用用户名和密码登录。填写手机号后，也可以用手机号登录。',
      genderLabel: '性别',
      heightLabel: '身高',
      weightLabel: '体重',
      ageLabel: '年龄',
      cmUnit: 'cm',
      kgUnit: 'kg',
      ageUnit: '岁',
      wechatSubmit: '微信注册',
      accountSubmit: '账号密码注册',
      footer: '注册成功后，可在“我的”页面继续编辑资料。',
      hasAccount: '已有账号？',
      goLogin: '去登录',
      chooseAvatarFailed: '未获取到头像',
      registerSuccess: '注册成功',
      avatarUploadPartial: '账号已创建。你可以稍后在个人资料页重新上传头像。',
      passwordRequired: '请设置密码',
      passwordLength: '密码至少 6 位',
      passwordMismatch: '两次输入的密码不一致'
    },
    statusBarHeight: 20,
    activeMode: 'wechat',
    wechatReady: false,
    checkingWechat: false,
    wechatNotice: '',
    supportsChooseAvatar: false,
    supportsNicknameInput: false,
    submitting: false,
    avatarPreviewPath: '/images/icons/default.png',
    localAvatarPath: '',
    remoteAvatarUrl: '',
    username: '',
    phone: '',
    password: '',
    confirmPassword: '',
    gender: '男',
    genderOptions: GENDER_OPTIONS,
    genderIndex: clampIndex(GENDER_OPTIONS.indexOf('男'), GENDER_OPTIONS, 0),
    heightOptions: HEIGHT_OPTIONS,
    heightIndex: clampIndex(HEIGHT_OPTIONS.indexOf(170), HEIGHT_OPTIONS, 50),
    heightValue: 170,
    weightOptions: WEIGHT_OPTIONS,
    weightIndex: clampIndex(WEIGHT_OPTIONS.indexOf(60), WEIGHT_OPTIONS, 30),
    weightValue: null,
    ageOptions: AGE_OPTIONS,
    ageIndex: clampIndex(AGE_OPTIONS.indexOf(25), AGE_OPTIONS, 20),
    ageValue: 25
  },

  onLoad(options = {}) {
    const systemInfo = wx.getSystemInfoSync()
    const app = getApp()
    const user = (app.globalData && app.globalData.userInfo) || null
    const activeMode = options.mode === 'account' ? 'account' : 'wechat'

    this.setData({
      statusBarHeight: systemInfo.statusBarHeight || 20,
      activeMode,
      supportsChooseAvatar: !!(wx.canIUse && wx.canIUse('button.open-type.chooseAvatar')),
      supportsNicknameInput: !!(wx.canIUse && wx.canIUse('input.type.nickname'))
    })

    if (user && user.id) this.prefillUser(user)
  },

  onShow() {
    if (this.data.activeMode === 'wechat') return this.refreshWechat()
  },

  refreshWechat() {
    return checkWechatAvailability(this)
  },

  prefillUser(user) {
    const app = getApp()
    const heightValue = Number(user.height_cm) || 170
    const weightValue = Number(user.weight_kg) || null
    const ageValue = Number(user.age) || 25
    const resolvedGender = GENDER_OPTIONS.includes(user.gender) ? user.gender : '男'
    this.setData({
      avatarPreviewPath: (app.globalData && app.globalData.avatarUrl) || '/images/icons/default.png',
      remoteAvatarUrl: user.avatar_url || '',
      username: user.username || '',
      phone: String(user.phone || '').replace(/\D/g, '').slice(0, 11),
      gender: resolvedGender,
      genderIndex: clampIndex(GENDER_OPTIONS.indexOf(resolvedGender), GENDER_OPTIONS, 0),
      heightIndex: clampIndex(HEIGHT_OPTIONS.indexOf(heightValue), HEIGHT_OPTIONS, 50),
      heightValue,
      weightIndex: clampIndex(WEIGHT_OPTIONS.indexOf(Math.round(weightValue || 60)), WEIGHT_OPTIONS, 30),
      weightValue,
      ageIndex: clampIndex(AGE_OPTIONS.indexOf(ageValue), AGE_OPTIONS, 20),
      ageValue
    })
  },

  goBack() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack()
      return
    }
    openRootPage(ROOT_ROUTES.profile)
  },

  goLogin() {
    const pages = getCurrentPages()
    const prevPage = pages.length > 1 ? pages[pages.length - 2] : null
    if (prevPage && prevPage.route === 'pages/login/login') {
      wx.navigateBack()
      return
    }
    wx.navigateTo({ url: '/pages/login/login' })
  },

  finishAfterSuccess() {
    const pages = getCurrentPages()
    const prevPage = pages.length > 1 ? pages[pages.length - 2] : null
    if (prevPage && prevPage.route === 'pages/login/login') {
      if (pages.length > 2) {
        wx.navigateBack({ delta: 2 })
        return
      }
      openRootPage(ROOT_ROUTES.profile)
      return
    }

    if (pages.length > 1) {
      wx.navigateBack()
      return
    }
    openRootPage(ROOT_ROUTES.profile)
  },

  switchMode(e) {
    if (this.data.submitting) return
    const activeMode = e.currentTarget.dataset.mode
    if (!activeMode || activeMode === this.data.activeMode) return
    this.setData({
      activeMode,
      password: '',
      confirmPassword: ''
    })
    if (activeMode === 'wechat') return this.refreshWechat()
  },

  applySelectedAvatar(filePath) {
    const resolvedPath = String(filePath || '').trim()
    if (!resolvedPath) {
      wx.showToast({ title: this.data.text.chooseAvatarFailed, icon: 'none' })
      return
    }

    this.setData({
      localAvatarPath: resolvedPath,
      remoteAvatarUrl: '',
      avatarPreviewPath: resolvedPath
    })
  },

  chooseAvatar() {
    wx.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const filePath = (res.tempFilePaths && res.tempFilePaths[0]) || ''
        this.applySelectedAvatar(filePath)
      }
    })
  },

  onChooseAvatar(e) {
    const filePath = (e.detail && e.detail.avatarUrl) || ''
    this.applySelectedAvatar(filePath)
  },

  commitUsername(value) {
    this.setData({ username: String(value || '').slice(0, 30) })
  },

  onUsernameInput(e) {
    this.commitUsername(e.detail.value)
  },

  onUsernameBlur(e) {
    this.commitUsername(e.detail.value)
  },

  onPhoneInput(e) {
    const phone = String(e.detail.value || '').replace(/\D/g, '').slice(0, 11)
    this.setData({ phone })
  },

  onPasswordInput(e) {
    this.setData({ password: String(e.detail.value || '').slice(0, 32) })
  },

  onConfirmPasswordInput(e) {
    this.setData({ confirmPassword: String(e.detail.value || '').slice(0, 32) })
  },

  onGenderChange(e) {
    const genderIndex = Number(e.detail.value || 0)
    this.setData({
      genderIndex,
      gender: GENDER_OPTIONS[genderIndex] || this.data.gender
    })
  },

  onHeightChange(e) {
    const heightIndex = Number(e.detail.value || 0)
    this.setData({ heightIndex, heightValue: HEIGHT_OPTIONS[heightIndex] || this.data.heightValue })
  },

  onWeightChange(e) {
    const weightIndex = Number(e.detail.value || 0)
    this.setData({ weightIndex, weightValue: WEIGHT_OPTIONS[weightIndex] || this.data.weightValue })
  },

  onAgeChange(e) {
    const ageIndex = Number(e.detail.value || 0)
    this.setData({ ageIndex, ageValue: AGE_OPTIONS[ageIndex] || this.data.ageValue })
  },

  validatePassword(mode) {
    const password = String(this.data.password || '').trim()
    const confirmPassword = String(this.data.confirmPassword || '').trim()

    if (mode === 'account') {
      if (!password) {
        wx.showToast({ title: this.data.text.passwordRequired, icon: 'none' })
        return { valid: false, password: '' }
      }
      if (password.length < 6) {
        wx.showToast({ title: this.data.text.passwordLength, icon: 'none' })
        return { valid: false, password: '' }
      }
      if (password !== confirmPassword) {
        wx.showToast({ title: this.data.text.passwordMismatch, icon: 'none' })
        return { valid: false, password: '' }
      }
      return { valid: true, password }
    }

    if (!password && !confirmPassword) return { valid: true, password: '' }
    if (password.length < 6) {
      wx.showToast({ title: this.data.text.passwordLength, icon: 'none' })
      return { valid: false, password: '' }
    }
    if (password !== confirmPassword) {
      wx.showToast({ title: this.data.text.passwordMismatch, icon: 'none' })
      return { valid: false, password: '' }
    }
    return { valid: true, password }
  },

  resolveSubmitValues(formValues = {}) {
    const username = trimValue(formValues.nickname || this.data.username, 30)
    const phoneInput = typeof formValues.phone === 'string' ? formValues.phone : this.data.phone
    const phone = String(phoneInput || '').replace(/\D/g, '')
    return { username, phone }
  },

  validateProfileFields(username, phone) {
    if (!username) {
      wx.showToast({ title: this.data.text.usernameRequired, icon: 'none' })
      return false
    }
    if (phone && !PHONE_PATTERN.test(phone)) {
      wx.showToast({ title: this.data.text.invalidPhone, icon: 'none' })
      return false
    }
    return true
  },

  buildCommonPayload(username, phone, password) {
    const payload = {
      username,
      avatar_url: this.data.localAvatarPath ? '' : this.data.remoteAvatarUrl,
      gender: this.data.gender,
      height_cm: this.data.heightValue,
      weight_kg: this.data.weightValue,
      age: this.data.ageValue
    }
    if (phone) payload.phone = phone
    if (password) payload.password = password
    return payload
  },

  async onRegisterSubmit(e = {}) {
    if (this.data.activeMode === 'account') {
      await this.onAccountRegister(e)
      return
    }
    await this.onWechatRegister(e)
  },

  async onWechatRegister(e = {}) {
    if (this.data.submitting || this.data.activeMode !== 'wechat') return

    const { username, phone } = this.resolveSubmitValues((e.detail && e.detail.value) || {})
    if (!this.validateProfileFields(username, phone)) return

    const validation = this.validatePassword('wechat')
    if (!validation.valid) return

    this.setData({ submitting: true, username, phone })
    try {
      if (!(await this.refreshWechat())) return
      const code = await requestLoginCode()
      const response = await wechatRegister({
        ...this.buildCommonPayload(username, phone, validation.password),
        code
      })
      await this.finalizeRegister(response)
    } catch (error) {
      showError(error, '注册失败')
    } finally {
      this.setData({ submitting: false })
    }
  },

  async onAccountRegister(e = {}) {
    if (this.data.submitting) return

    const { username, phone } = this.resolveSubmitValues((e.detail && e.detail.value) || {})
    if (!this.validateProfileFields(username, phone)) return

    const validation = this.validatePassword('account')
    if (!validation.valid) return

    this.setData({ submitting: true, username, phone })
    try {
      const response = await accountRegister(this.buildCommonPayload(username, phone, validation.password))
      await this.finalizeRegister(response)
    } catch (error) {
      showError(error, '注册失败')
    } finally {
      this.setData({ submitting: false })
    }
  },

  async finalizeRegister(response) {
    const app = getApp()
    let sessionUser = app.startUserSession(response)
    if (!sessionUser) {
      throw new Error((response && response.message) || '注册失败')
    }

    let avatarUploadError = null
    if (this.data.localAvatarPath) {
      try {
        const uploadResponse = await uploadUserAvatar(sessionUser.id, this.data.localAvatarPath)
        if (!uploadResponse || !uploadResponse.user) throw new Error('头像上传失败')
        sessionUser = app.applyUserSession(uploadResponse.user) || sessionUser
      } catch (error) {
        avatarUploadError = error
      }
    }

    this.setData({
      localAvatarPath: avatarUploadError ? this.data.localAvatarPath : '',
      remoteAvatarUrl: sessionUser.avatar_url || '',
      avatarPreviewPath: sessionUser.avatarUrl || sessionUser.avatar_url || this.data.avatarPreviewPath,
      username: sessionUser.username || this.data.username,
      phone: String(sessionUser.phone || this.data.phone || '').replace(/\D/g, '').slice(0, 11)
    })

    if (avatarUploadError) {
      wx.showModal({
        title: this.data.text.registerSuccess,
        content: this.data.text.avatarUploadPartial,
        showCancel: false,
        success: () => this.finishAfterSuccess()
      })
      return
    }

    wx.showToast({ title: this.data.text.registerSuccess, icon: 'success' })
    this.finishAfterSuccess()
  }
})
