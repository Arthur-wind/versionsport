const { updateUserProfile, uploadUserAvatar, sendPhoneCode, verifyPhone } = require('../../services/user.js')
const session = require('../../core/session.js')
const { formatErrorMessage, showError } = require('../../core/ui.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')
const { requestLoginCode } = require('../../utils/wechat-auth.js')

const GENDER_OPTIONS = ['未填写', '男', '女', '其他', '保密']
const PHONE_PATTERN = /^1\d{10}$/
const SMS_MOBILE = /^1[3-9][0-9]{9}$/

function canVerifyPhone(user) {
  return !!user && user.role !== 'admin' && !user.is_admin
}

// 表单全程保留输入文本。只校验用户改动过的值，避免历史资料被取整或替换为空值。
const BODY_FIELDS = [
  { field: 'weightValue', key: 'weight_kg', min: 20, max: 300, pattern: /^\d+(\.\d)?$/, hint: '体重 20–300 kg，最多一位小数' },
  { field: 'heightValue', key: 'height_cm', min: 100, max: 250, pattern: /^\d+$/, hint: '身高 100–250 cm，请填整数' },
  { field: 'ageValue', key: 'age', min: 5, max: 120, pattern: /^\d+$/, hint: '年龄 5–120 岁，请填整数' }
]

function profileForm(user) {
  const form = {
    username: user.username || '', phone: user.phone || '', expertise: user.expertise || '',
    gender: user.gender || ''
  }
  for (const { field, key } of BODY_FIELDS) {
    form[field] = user[key] === undefined || user[key] === null ? '' : String(user[key])
  }
  return form
}

function changedFields(form, original) {
  const payload = {}
  if (form.username !== original.username) {
    const username = form.username.trim()
    if (!username) throw new Error('请输入用户名')
    if (!/^[0-9A-Za-z_\-\u4e00-\u9fff ]{1,30}$/.test(username)) throw new Error('请使用中文、字母、数字、空格、- 或 _')
    payload.username = username.replace(/ +/g, ' ')
  }
  if (form.phone !== original.phone) {
    if (form.phoneVerified) throw new Error('请先验证新手机号或取消换号')
    if (form.phone && !PHONE_PATTERN.test(form.phone)) throw new Error('请输入正确的 11 位手机号')
    payload.phone = form.phone || null
  }
  if (form.role === 'coach' && form.expertise !== original.expertise) payload.expertise = form.expertise
  if (form.gender !== original.gender) payload.gender = form.gender || null

  for (const { field, key, pattern, min, max, hint } of BODY_FIELDS) {
    if (form[field] === original[field]) continue
    const raw = String(form[field]).trim()
    if (raw && (!pattern.test(raw) || Number(raw) < min || Number(raw) > max)) throw new Error(hint)
    const value = raw ? Number(raw) : null
    if (value !== (original[field] === '' ? null : Number(original[field]))) payload[key] = value
  }
  return payload
}

function resolveIdentityLabel(role) {
  if (role === 'admin') return '管理员'
  if (role === 'coach') return '教练'
  if (role === 'vip') return 'VIP用户'
  return '普通用户'
}

function buildAvatarUploadWarning(error) {
  const message = formatErrorMessage(error, '头像上传失败')
  const lowerMessage = message.toLowerCase()

  if (
    lowerMessage.includes('permission denied') ||
    lowerMessage.includes('not writable') ||
    lowerMessage.includes('avatar storage directory')
  ) {
    return '基础资料已保存。头像暂时无法上传，请稍后重试。'
  }

  return `基础资料已保存，但头像上传失败：${message}`
}

Page({
  data: {
    text: {
      back: '返回',
      title: '编辑个人资料',
      desc: '身体数据均为选填。体重用于估算运动消耗。',
      avatarAction: '更换',
      usernameLabel: '用户名',
      usernamePlaceholder: '请输入用户名',
      phoneLabel: '手机号（选填）',
      phonePlaceholder: '可选 11 位手机号',
      sectionTitle: '身体数据（选填）',
      expertiseLabel: '擅长领域',
      expertisePlaceholder: '例如：深蹲纠正、减脂训练、核心稳定',
      genderLabel: '性别',
      heightLabel: '身高',
      weightLabel: '体重',
      ageLabel: '年龄',
      cmUnit: 'cm',
      kgUnit: 'kg',
      ageUnit: '岁',
      submit: '保存资料',
      logout: '退出登录',
      logoutTitle: '退出登录',
      logoutContent: '确认退出当前账号吗？',
      cancel: '取消',
      savedTitle: '资料已保存',
      saveSuccess: '保存成功',
      logoutSuccess: '已退出登录',
      loginRequired: '请先登录',
      userLoadFailed: '用户信息加载失败',
      missingUser: '用户信息缺失',
      saveFailed: '保存失败',
      wechatLoginType: '微信账号',
      accountLoginType: '账号密码'
    },
    statusBarHeight: 20,
    saving: false,
    loggingOut: false,
    avatarPreviewPath: '/images/icons/default.png',
    localAvatarPath: '',
    userId: 0,
    loginTypeLabel: '--',
    identityLabel: '--',
    username: '',
    phone: '',
    phoneEnabled: false,
    phoneWechat: false,
    phoneVerified: false,
    phoneChanged: false,
    phoneMode: '',
    phoneAction: '',
    phoneRemaining: 0,
    phoneError: '',
    role: 'normal',
    expertise: '',
    gender: '',
    genderOptions: GENDER_OPTIONS,
    genderIndex: 0,
    heightValue: '',
    weightValue: '',
    ageValue: ''
  },

  onLoad() {
    const systemInfo = wx.getSystemInfoSync()
    this.setData({ statusBarHeight: systemInfo.statusBarHeight || 20 })
    return this.loadProfile()
  },

  onShow() {
    this.hidden = false
    if (this.data.userId && !session.isTokenCurrent(this.profileToken)) {
      this.setData({ phoneEnabled: false, phoneMode: '', phone: '', userId: 0 })
      return this.goBack()
    }
    this.syncPhoneTimer()
  },

  onHide() {
    this.hidden = true
    clearTimeout(this.phoneTimer)
  },

  onUnload() {
    this.profileToken = ''
    clearTimeout(this.phoneTimer)
    clearTimeout(this.returnTimer)
  },

  goBack() {
    if (getCurrentPages().length > 1) return wx.navigateBack()
    openRootPage(ROOT_ROUTES.profile)
  },

  async loadProfile() {
    const app = getApp()
    const token = this.profileToken = session.getToken()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      wx.showToast({ title: this.data.text.loginRequired, icon: 'none' })
      this.returnTimer = setTimeout(() => {
        if (!session.isLoggedIn()) wx.redirectTo({ url: '/pages/login/login?returnTo=profileEdit' })
      }, 300)
      return
    }

    const user = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
    if (this.profileToken !== token || !session.isTokenCurrent(token)) return
    if (!user || !user.id) {
      wx.showToast({ title: this.data.text.userLoadFailed, icon: 'none' })
      return
    }

    this.initialForm = profileForm(user)
    const loginTypeMap = {
      wechat: this.data.text.wechatLoginType,
      account: this.data.text.accountLoginType
    }

    this.setData({
      userId: Number(user.id || 0),
      loginTypeLabel: loginTypeMap[user.login_type] || '--',
      identityLabel: resolveIdentityLabel(user.role),
      avatarPreviewPath: (app.globalData && app.globalData.avatarUrl) || '/images/icons/default.png',
      role: user.role || 'normal',
      phoneEnabled: canVerifyPhone(user),
      phoneWechat: user.login_type === 'wechat',
      phoneVerified: canVerifyPhone(user) && user.phone_verified === true,
      ...this.initialForm,
      genderIndex: Math.max(0, GENDER_OPTIONS.indexOf(this.initialForm.gender))
    })
  },

  chooseAvatar() {
    const token = this.profileToken
    wx.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        if (this.profileToken !== token || !session.isTokenCurrent(token)) return
        const filePath = (res.tempFilePaths && res.tempFilePaths[0]) || ''
        if (!filePath) return
        this.setData({ localAvatarPath: filePath, avatarPreviewPath: filePath })
      }
    })
  },

  onUsernameInput(e) {
    this.setData({ username: String(e.detail.value || '').slice(0, 30) })
  },

  onPhoneInput(e) {
    if (this.data.phoneAction || this.data.phoneMode === 'unbind') return
    const phone = String(e.detail.value || '').replace(/\D/g, '').slice(0, 11)
    if (phone !== this.data.phone) {
      this.setData({ phone, phoneChanged: phone !== this.initialForm.phone, phoneMode: '', phoneError: '' })
    }
  },

  currentPhoneUser() {
    return this.data.phoneEnabled && session.isTokenCurrent(this.profileToken) &&
      session.getUserId() === this.data.userId && canVerifyPhone(session.getUser())
  },

  syncPhoneTimer() {
    clearTimeout(this.phoneTimer)
    if (this.hidden || !this.currentPhoneUser()) return
    const phoneRemaining = Math.max(0, Math.ceil(((this.phoneUntil || 0) - Date.now()) / 1000))
    if (phoneRemaining !== this.data.phoneRemaining) this.setData({ phoneRemaining })
    if (phoneRemaining) this.phoneTimer = setTimeout(() => this.syncPhoneTimer(), 1000)
  },

  startPhoneCooldown(seconds) {
    this.phoneUntil = Date.now() + 1000 * (Number.isInteger(seconds) && seconds > 0 ? seconds : 60)
    this.syncPhoneTimer()
  },

  phoneFailure(error) {
    if (error.requestUrl || error.code === 'SERVER_NOT_CONFIGURED') return showError(error)
    if (error.statusCode === 429) {
      const detail = error.response && error.response.detail
      this.startPhoneCooldown(detail && detail.retry_after)
      return this.setData({ phoneError: '操作过于频繁，请稍后再试。' })
    }
    const hints = {
      SMS_UNAVAILABLE: '短信服务暂不可用，请稍后再试。',
      PHONE_IN_USE: '该手机号已被其他账号使用。',
      SMS_INVALID_CODE: '验证码无效或已过期，请重新核对。',
      IDENTITY_FAILED: this.data.phoneWechat ? '微信身份验证失败，请重试。' : '登录密码错误，请重试。',
      WECHAT_LOGIN_CODE_EMPTY: '获取微信身份失败，请重试。',
      WECHAT_LOGIN_CODE_FAIL: '获取微信身份失败，请重试。'
    }
    const phoneError = Object.prototype.hasOwnProperty.call(hints, error.code) ? hints[error.code] : '操作失败，请稍后重试。'
    this.setData({ phoneError })
  },

  async requestPhoneCode() {
    const { phone, phoneVerified, phoneMode, phoneAction, saving, loggingOut } = this.data
    if (!this.currentPhoneUser() || phoneAction || saving || loggingOut || phoneMode === 'unbind' ||
        (phoneVerified && phone === this.initialForm.phone)) return
    if (!SMS_MOBILE.test(phone)) return this.setData({ phoneError: '请输入正确的 11 位手机号' })
    if (Date.now() < (this.phoneUntil || 0)) {
      if (!phoneMode) this.setData({ phoneMode: 'bind', phoneError: '' })
      return
    }
    this.setData({ phoneAction: 'send', phoneError: '' })
    try {
      const result = await sendPhoneCode(phone)
      if (!this.currentPhoneUser()) return
      if (!result || result.success !== true) throw new Error()
      this.startPhoneCooldown(result.retry_after)
      this.setData({ phoneMode: 'bind' })
    } catch (error) {
      if (this.currentPhoneUser()) this.phoneFailure(error)
    } finally {
      if (this.currentPhoneUser()) this.setData({ phoneAction: '' })
    }
  },

  beginUnbind() {
    const { phoneVerified, phoneChanged, phoneAction, saving, loggingOut } = this.data
    if (!this.currentPhoneUser() || !phoneVerified || phoneChanged || phoneAction || saving || loggingOut) return
    this.setData({ phoneMode: 'unbind', phoneError: '' })
  },

  cancelPhone() {
    if (this.data.phoneAction || !this.currentPhoneUser()) return
    const phone = this.data.phoneVerified ? this.initialForm.phone : this.data.phone
    this.setData({ phoneMode: '', phoneError: '', phone, phoneChanged: phone !== this.initialForm.phone })
  },

  async submitPhone(event) {
    const { phoneMode, phoneAction, phoneVerified, saving, loggingOut, phoneWechat, userId } = this.data
    if (!this.currentPhoneUser() || phoneAction || saving || loggingOut || !phoneMode) return
    const unbind = phoneMode === 'unbind'
    const phone = unbind ? '' : this.data.phone
    if (unbind ? !phoneVerified : !SMS_MOBILE.test(phone)) return
    // 凭证仅从原生表单读取。提交后销毁输入框，不写入页面数据、账号资料或缓存。
    const { password, code } = event.detail.value
    if (!unbind && !/^[0-9]{6}$/.test(code)) return this.setData({ phoneError: '请输入 6 位短信验证码' })
    if (!phoneWechat && !password) return this.setData({ phoneError: '请输入当前登录密码' })
    this.setData({ phoneAction: 'confirm', phoneError: '' })
    try {
      const credentials = phoneWechat ? { wechat_code: await requestLoginCode() } : { password }
      if (!this.currentPhoneUser()) return
      const result = await verifyPhone({ phone, ...credentials, ...(unbind ? {} : { code }) })
      if (!this.currentPhoneUser()) return
      if (!result || result.success !== true || result.phone !== phone || result.phone_verified !== !unbind) {
        throw new Error()
      }
      if (!getApp().applyUserSession({ id: userId, phone, phone_verified: !unbind })) return
      this.initialForm.phone = phone
      this.setData({ phone, phoneChanged: false, phoneVerified: !unbind, phoneMode: '' })
      wx.showToast({ title: unbind ? '手机号已解绑' : '手机号已验证', icon: 'success' })
    } catch (error) {
      if (this.currentPhoneUser()) this.phoneFailure(error)
    } finally {
      if (this.currentPhoneUser()) this.setData({ phoneAction: '' })
    }
  },

  onExpertiseInput(e) {
    this.setData({ expertise: String(e.detail.value || '').slice(0, 200) })
  },

  onGenderChange(e) {
    const genderIndex = Number(e.detail.value)
    if (!GENDER_OPTIONS[genderIndex]) return
    this.setData({ genderIndex, gender: genderIndex === 0 ? '' : GENDER_OPTIONS[genderIndex] })
  },

  onBodyInput(e) {
    const field = e.currentTarget.dataset.field
    if (!BODY_FIELDS.some(item => item.field === field)) return
    this.setData({ [field]: String(e.detail.value) })
  },

  confirmLogout() {
    return new Promise((resolve) => {
      wx.showModal({
        title: this.data.text.logoutTitle,
        content: this.data.text.logoutContent,
        confirmText: this.data.text.logout,
        cancelText: this.data.text.cancel,
        success: (res) => resolve(!!res.confirm),
        fail: () => resolve(false)
      })
    })
  },

  async onLogoutTap() {
    if (this.data.saving || this.data.loggingOut || this.data.phoneAction) return

    const confirmed = await this.confirmLogout()
    if (!confirmed || !session.isTokenCurrent(this.profileToken) || this.data.phoneAction) return

    this.setData({ loggingOut: true })
    try {
      const revoked = await getApp().logout()
      wx.showToast({
        title: revoked ? this.data.text.logoutSuccess : '已退出此设备',
        icon: revoked ? 'success' : 'none'
      })
      setTimeout(() => {
        this.setData({ loggingOut: false })
        openRootPage(ROOT_ROUTES.profile)
      }, 300)
    } catch (error) {
      this.setData({ loggingOut: false })
      showError(error, this.data.text.logoutTitle)
    }
  },

  async saveProfile() {
    if (this.data.saving || this.data.loggingOut || this.data.phoneAction || this.data.phoneMode) return
    const { userId, localAvatarPath } = this.data
    if (!userId) {
      wx.showToast({ title: this.data.text.missingUser, icon: 'none' })
      return
    }

    // 资料更新和头像上传分别读取当前令牌。每个异步步骤都必须属于打开表单时的会话。
    const token = this.profileToken
    const current = () => this.profileToken === token && session.isTokenCurrent(token) && session.getUserId() === userId
    if (!current()) return
    const returnToProfile = () => {
      const pages = getCurrentPages()
      if (current() && pages[pages.length - 1] === this) this.goBack()
    }
    this.setData({ saving: true })
    try {
      // 头像仍通过专用接口更新。仅更换头像时也先验证用户会话。
      const updateResponse = await updateUserProfile(userId, changedFields(this.data, this.initialForm))

      if (!current()) return
      let user = updateResponse && updateResponse.user
      if (!user || Number(user.id) !== userId || updateResponse.success === false) {
        throw new Error((updateResponse && updateResponse.message) || this.data.text.saveFailed)
      }
      let avatarUploadError = null

      if (localAvatarPath) {
        try {
          const uploadResponse = await uploadUserAvatar(userId, localAvatarPath)
          const uploadedUser = uploadResponse && uploadResponse.user
          if (!uploadedUser || Number(uploadedUser.id) !== userId || uploadResponse.success === false || !uploadedUser.avatar_url) {
            throw new Error((uploadResponse && uploadResponse.message) || '头像上传失败')
          }
          user = uploadedUser
        } catch (error) {
          avatarUploadError = error
        }
        if (!current()) return
      }

      const sessionUser = getApp().applyUserSession(user)
      if (!sessionUser) return
      this.setData({
        localAvatarPath: '',
        avatarPreviewPath: sessionUser.avatarUrl || '/images/icons/default.png',
        role: sessionUser.role || this.data.role,
        identityLabel: resolveIdentityLabel(sessionUser.role),
        expertise: sessionUser.expertise || ''
      })

      if (avatarUploadError) {
        wx.showModal({
          title: this.data.text.savedTitle,
          content: buildAvatarUploadWarning(avatarUploadError),
          showCancel: false,
          success: returnToProfile
        })
        return
      }

      wx.showToast({ title: this.data.text.saveSuccess, icon: 'success' })
      this.returnTimer = setTimeout(returnToProfile, 500)
    } catch (error) {
      if (current()) showError(error, this.data.text.saveFailed)
    } finally {
      if (this.profileToken === token) this.setData({ saving: false })
    }
  }
})
