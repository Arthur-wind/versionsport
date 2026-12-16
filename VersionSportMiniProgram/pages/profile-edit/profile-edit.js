const { updateUserProfile, uploadUserAvatar } = require('../../services/user.js')
const session = require('../../core/session.js')
const { formatErrorMessage, showError } = require('../../core/ui.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')

const GENDER_OPTIONS = ['\u7537', '\u5973']
const HEIGHT_OPTIONS = Array.from({ length: 101 }, (_, index) => 120 + index)
const WEIGHT_OPTIONS = Array.from({ length: 121 }, (_, index) => 30 + index)
const AGE_OPTIONS = Array.from({ length: 76 }, (_, index) => 5 + index)
const PHONE_PATTERN = /^1\d{10}$/

function pickIndex(list, value, fallback) {
  const index = list.indexOf(value)
  return index >= 0 ? index : fallback
}

function resolveIdentityLabel(role) {
  if (role === 'admin') return '管理员'
  if (role === 'coach') return '\u6559\u7ec3'
  if (role === 'vip') return 'VIP\u7528\u6237'
  return '\u666e\u901a\u7528\u6237'
}

function buildAvatarUploadWarning(error) {
  const message = formatErrorMessage(error, '\u5934\u50cf\u4e0a\u4f20\u5931\u8d25')
  const lowerMessage = message.toLowerCase()

  if (
    lowerMessage.includes('permission denied') ||
    lowerMessage.includes('not writable') ||
    lowerMessage.includes('avatar storage directory')
  ) {
    return '\u57fa\u7840\u8d44\u6599\u5df2\u4fdd\u5b58\uff0c\u4f46\u670d\u52a1\u5668\u5f53\u524d\u6ca1\u6709\u5934\u50cf\u5199\u5165\u6743\u9650\u3002\u8bf7\u4fee\u590d uploads/avatars \u76ee\u5f55\u6743\u9650\u540e\uff0c\u518d\u91cd\u65b0\u4e0a\u4f20\u5934\u50cf\u3002'
  }

  return `\u57fa\u7840\u8d44\u6599\u5df2\u4fdd\u5b58\uff0c\u4f46\u5934\u50cf\u4e0a\u4f20\u5931\u8d25\uff1a${message}`
}

Page({
  data: {
    text: {
      back: '\u8fd4\u56de',
      title: '\u7f16\u8f91\u4e2a\u4eba\u8d44\u6599',
      desc: '\u586b\u597d\u8eab\u4f53\u6570\u636e\uff0c\u6559\u7ec3\u624d\u80fd\u7ed9\u4f60\u66f4\u51c6\u7684\u5efa\u8bae\u3002',
      currentLoginType: '\u5f53\u524d\u767b\u5f55\u65b9\u5f0f',
      identityLabel: '\u5f53\u524d\u8eab\u4efd',
      avatarTitle: '\u7528\u6237\u5934\u50cf',
      avatarDesc: '\u70b9\u51fb\u66f4\u6362\u5934\u50cf',
      avatarAction: '\u66f4\u6362',
      usernameLabel: '\u7528\u6237\u540d',
      usernamePlaceholder: '\u8bf7\u8f93\u5165\u7528\u6237\u540d',
      phoneLabel: '\u624b\u673a\u53f7',
      phonePlaceholder: '\u53ef\u9009 11 \u4f4d\u624b\u673a\u53f7',
      sectionTitle: '\u57fa\u7840\u8d44\u6599',
      expertiseLabel: '\u64c5\u957f\u9886\u57df',
      expertisePlaceholder: '\u4f8b\u5982\uff1a\u6df1\u8e72\u7ea0\u6b63\u3001\u51cf\u8102\u8bad\u7ec3\u3001\u6838\u5fc3\u7a33\u5b9a',
      genderLabel: '\u6027\u522b',
      heightLabel: '\u8eab\u9ad8',
      weightLabel: '\u4f53\u91cd',
      ageLabel: '\u5e74\u9f84',
      cmUnit: 'cm',
      kgUnit: 'kg',
      ageUnit: '\u5c81',
      submit: '\u4fdd\u5b58\u8d44\u6599',
      logout: '\u9000\u51fa\u767b\u5f55',
      logoutTitle: '\u9000\u51fa\u767b\u5f55',
      logoutContent: '\u786e\u8ba4\u9000\u51fa\u5f53\u524d\u8d26\u53f7\u5417\uff1f',
      cancel: '\u53d6\u6d88',
      savedTitle: '\u8d44\u6599\u5df2\u4fdd\u5b58',
      saveSuccess: '\u4fdd\u5b58\u6210\u529f',
      logoutSuccess: '\u5df2\u9000\u51fa\u767b\u5f55',
      loginRequired: '\u8bf7\u5148\u767b\u5f55',
      userLoadFailed: '\u7528\u6237\u4fe1\u606f\u52a0\u8f7d\u5931\u8d25',
      missingUser: '\u7528\u6237\u4fe1\u606f\u7f3a\u5931',
      usernameRequired: '\u8bf7\u8f93\u5165\u7528\u6237\u540d',
      invalidPhone: '\u8bf7\u8f93\u5165\u6b63\u786e\u7684 11 \u4f4d\u624b\u673a\u53f7',
      saveFailed: '\u4fdd\u5b58\u5931\u8d25',
      wechatLoginType: '\u5fae\u4fe1\u8d26\u53f7',
      accountLoginType: '\u8d26\u53f7\u5bc6\u7801'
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
    role: 'normal',
    expertise: '',
    gender: '\u7537',
    genderOptions: GENDER_OPTIONS,
    genderIndex: pickIndex(GENDER_OPTIONS, '\u7537', 0),
    heightOptions: HEIGHT_OPTIONS,
    heightIndex: pickIndex(HEIGHT_OPTIONS, 170, 50),
    heightValue: 170,
    weightOptions: WEIGHT_OPTIONS,
    weightIndex: pickIndex(WEIGHT_OPTIONS, 60, 30),
    weightValue: null,
    ageOptions: AGE_OPTIONS,
    ageIndex: pickIndex(AGE_OPTIONS, 25, 20),
    ageValue: 25
  },

  onLoad() {
    const systemInfo = wx.getSystemInfoSync()
    this.setData({ statusBarHeight: systemInfo.statusBarHeight || 20 })
    this.loadProfile()
  },

  onUnload() {
    this.profileToken = ''
    clearTimeout(this.returnTimer)
  },

  goBack() {
    wx.navigateBack()
  },

  async loadProfile() {
    const app = getApp()
    const token = this.profileToken = session.getToken()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      wx.showToast({ title: this.data.text.loginRequired, icon: 'none' })
      this.returnTimer = setTimeout(() => {
        if (!session.isLoggedIn()) wx.redirectTo({ url: '/pages/login/login' })
      }, 300)
      return
    }

    const user = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
    if (this.profileToken !== token || !session.isTokenCurrent(token)) return
    if (!user || !user.id) {
      wx.showToast({ title: this.data.text.userLoadFailed, icon: 'none' })
      return
    }

    const heightValue = Number(user.height_cm) || 170
    const weightValue = Number(user.weight_kg) || null
    const ageValue = Number(user.age) || 25
    const resolvedGender = GENDER_OPTIONS.includes(user.gender) ? user.gender : '\u7537'
    const loginTypeMap = {
      wechat: this.data.text.wechatLoginType,
      account: this.data.text.accountLoginType
    }

    this.setData({
      userId: Number(user.id || 0),
      loginTypeLabel: loginTypeMap[user.login_type] || '--',
      identityLabel: resolveIdentityLabel(user.role),
      avatarPreviewPath: (app.globalData && app.globalData.avatarUrl) || '/images/icons/default.png',
      username: user.username || '',
      phone: user.phone || '',
      role: user.role || 'normal',
      expertise: user.expertise || '',
      gender: resolvedGender,
      genderIndex: pickIndex(GENDER_OPTIONS, resolvedGender, 0),
      heightIndex: pickIndex(HEIGHT_OPTIONS, heightValue, pickIndex(HEIGHT_OPTIONS, 170, 50)),
      heightValue,
      weightIndex: pickIndex(WEIGHT_OPTIONS, Math.round(weightValue), pickIndex(WEIGHT_OPTIONS, 60, 30)),
      weightValue,
      ageIndex: pickIndex(AGE_OPTIONS, ageValue, pickIndex(AGE_OPTIONS, 25, 20)),
      ageValue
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
    const phone = String(e.detail.value || '').replace(/\D/g, '').slice(0, 11)
    this.setData({ phone })
  },

  onExpertiseInput(e) {
    this.setData({ expertise: String(e.detail.value || '').slice(0, 120) })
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
    if (this.data.saving || this.data.loggingOut) return

    const confirmed = await this.confirmLogout()
    if (!confirmed) return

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
    if (this.data.saving || this.data.loggingOut) return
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
      if (current()) wx.navigateBack()
    }
    const username = String(this.data.username || '').trim()
    const phone = String(this.data.phone || '').replace(/\D/g, '')

    if (!username) {
      wx.showToast({ title: this.data.text.usernameRequired, icon: 'none' })
      return
    }

    if (phone && !PHONE_PATTERN.test(phone)) {
      wx.showToast({ title: this.data.text.invalidPhone, icon: 'none' })
      return
    }

    this.setData({ saving: true })
    try {
      // 头像由专用上传接口更新。提前写入空地址会在上传失败时丢失旧头像。
      const updateResponse = await updateUserProfile(userId, {
        username,
        phone,
        expertise: this.data.role === 'coach' ? this.data.expertise : '',
        gender: this.data.gender,
        height_cm: this.data.heightValue,
        weight_kg: this.data.weightValue,
        age: this.data.ageValue
      })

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
