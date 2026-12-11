const API = require('../../utils/api.js')
const { requestLoginCode, showUserError } = require('../../utils/wechat-auth.js')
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
      // desc: '手机号仅作为资料登记信息保存，不再作为单独注册方式。',
      wechatTab: '微信注册',
      accountTab: '账号密码注册',
      wechatHint: '使用微信创建账户，并登记手机号等基础资料。',
      accountHint: '填写昵称、手机号和密码，创建账号密码账户。',
      sectionAccount: '账户信息',
      sectionProfile: '基础资料',
      avatarTitle: '头像与昵称',
      avatarDesc: '可使用微信头像，也可以手动选择本地头像。',
      avatarAction: '选择头像',
      usernameLabel: '用户昵称',
      usernamePlaceholder: '请输入你想展示的昵称',
      usernameRequired: '请填写昵称',
      phoneLabel: '手机号',
      phonePlaceholder: '请输入 11 位手机号',
      phoneRequired: '请填写手机号',
      invalidPhone: '请输入正确的 11 位手机号',
      wechatPasswordLabel: '登录密码（可选）',
      accountPasswordLabel: '登录密码',
      passwordPlaceholder: '至少 6 位',
      confirmPasswordLabel: '确认密码',
      confirmPasswordPlaceholder: '再次输入密码',
      passwordTipWechat: '如果不设置密码，后续仍可使用微信登录。',
      passwordTipAccount: '设置后可使用用户名、邮箱或手机号配合密码登录。',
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
      avatarUploadPartial: '账号已创建，但头像上传失败，当前先显示本地头像。你可以稍后到个人资料页重新上传。',
      passwordRequired: '请设置密码',
      passwordLength: '密码至少 6 位',
      passwordMismatch: '两次输入的密码不一致'
    },
    statusBarHeight: 20,
    activeMode: 'wechat',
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
    weightValue: 60,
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

  prefillUser(user) {
    const app = getApp()
    const heightValue = Number(user.height_cm) || 170
    const weightValue = Number(user.weight_kg) || 60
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
      weightIndex: clampIndex(WEIGHT_OPTIONS.indexOf(Math.round(weightValue)), WEIGHT_OPTIONS, 30),
      weightValue: Math.round(weightValue),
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
    const activeMode = e.currentTarget.dataset.mode
    if (!activeMode || activeMode === this.data.activeMode) return
    this.setData({
      activeMode,
      password: '',
      confirmPassword: ''
    })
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
    const phone = String(formValues.phone || this.data.phone || '').replace(/\D/g, '').slice(0, 11)
    return { username, phone }
  },

  validateProfileFields(username, phone) {
    if (!username) {
      wx.showToast({ title: this.data.text.usernameRequired, icon: 'none' })
      return false
    }
    if (!phone) {
      wx.showToast({ title: this.data.text.phoneRequired, icon: 'none' })
      return false
    }
    if (!PHONE_PATTERN.test(phone)) {
      wx.showToast({ title: this.data.text.invalidPhone, icon: 'none' })
      return false
    }
    return true
  },

  buildCommonPayload(username, phone, password) {
    const payload = {
      username,
      phone,
      avatar_url: this.data.localAvatarPath ? '' : this.data.remoteAvatarUrl,
      gender: this.data.gender,
      height_cm: this.data.heightValue,
      weight_kg: this.data.weightValue,
      age: this.data.ageValue
    }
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
    if (this.data.submitting) return

    const { username, phone } = this.resolveSubmitValues((e.detail && e.detail.value) || {})
    if (!this.validateProfileFields(username, phone)) return

    const validation = this.validatePassword('wechat')
    if (!validation.valid) return

    this.setData({ submitting: true, username, phone })
    try {
      const code = await requestLoginCode()
      const response = await API.wechatRegister({
        ...this.buildCommonPayload(username, phone, validation.password),
        code
      })
      await this.finalizeRegister(response)
    } catch (error) {
      showUserError(error, '注册失败')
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
      const response = await API.accountRegister(this.buildCommonPayload(username, phone, validation.password))
      await this.finalizeRegister(response)
    } catch (error) {
      showUserError(error, '注册失败')
    } finally {
      this.setData({ submitting: false })
    }
  },

  async finalizeRegister(response) {
    let user = (response && response.user) || null
    if (!user || !user.id) {
      throw new Error((response && response.message) || '注册失败')
    }

    let avatarUploadError = null
    if (this.data.localAvatarPath) {
      try {
        const uploadResponse = await API.uploadUserAvatar(user.id, this.data.localAvatarPath)
        user = (uploadResponse && uploadResponse.user) || user
      } catch (error) {
        avatarUploadError = error
        user = {
          ...user,
          avatar_url: user.avatar_url || this.data.localAvatarPath
        }
      }
    }

    const sessionUser = getApp().applyUserSession(user) || user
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
    setTimeout(() => this.finishAfterSuccess(), 500)
  }
})
