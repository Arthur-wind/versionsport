const API = require('../../utils/api.js')
const { formatErrorMessage } = require('../../utils/wechat-auth.js')

const DEFAULT_SUGGESTIONS = [
  '如何正确做深蹲？',
  '俯卧撑时塌腰怎么办？',
  '平板支撑怎么避免腰酸？',
  '新手一周训练几次比较合适？'
]

function createMessage(role, content, extras = {}) {
  return {
    id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    role,
    content,
    knowledgeCards: extras.knowledgeCards || [],
    source: extras.source || 'text',
    messageType: extras.messageType || 'text'
  }
}

function createWelcomeMessage(profileName = '') {
  const personalizedSuffix = profileName
    ? `我会结合 ${profileName} 的基础资料和近期训练情况来回答。`
    : '登录后我也可以结合你的基础资料和近期训练情况来回答。'

  return createMessage(
    'assistant',
    `我是你的教练，动作、呼吸、训练安排随便问。${personalizedSuffix}`
  )
}

function resolveQuotaText(user) {
  if (!user) return '登录后就能问教练'
  if (user.role === 'coach') return '教练身份不限次数'
  if (user.role === 'vip') return 'VIP 用户不限次数'
  if (user.role === 'admin') return '管理员不限次数'
  return `普通用户剩余 ${Math.max(0, Number(user.ai_remaining || 0))}/3 次提问`
}

function resolveQuotaClass(user) {
  if (!user) return 'quota-warning'
  if (user.role === 'normal' && Number(user.ai_remaining || 0) <= 0) return 'quota-warning'
  return 'quota-normal'
}

Page({
  data: {
    messages: [createWelcomeMessage()],
    inputValue: '',
    suggestions: DEFAULT_SUGGESTIONS,
    sending: false,
    scrollIntoView: '',
    userProfile: null,
    quotaText: '登录后就能问教练',
    quotaClass: 'quota-warning'
  },

  async onLoad() {
    const ready = await this.prepareUserProfile()
    this.scrollToLatest()
    if (!ready) {
      wx.showModal({
        title: '请先登录',
        content: '先登录，然后就可以跟教练聊天了。',
        showCancel: false,
        success: () => wx.redirectTo({ url: '/pages/login/login' })
      })
    }
  },

  resolveCurrentUserId() {
    const app = getApp()
    return app.isLoggedIn && app.isLoggedIn() ? Number(app.globalData.userId || 0) : 0
  },

  async prepareUserProfile() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) return false

    try {
      const latestUser = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
      if (!latestUser || !latestUser.id) return false

      const userProfile = this.buildUserProfilePayload(latestUser)
      const profileName = String(userProfile.username || '').trim()
      this.setData({
        userProfile: latestUser,
        quotaText: resolveQuotaText(latestUser),
        quotaClass: resolveQuotaClass(latestUser),
        messages: [createWelcomeMessage(profileName)]
      })
      return true
    } catch (error) {
      return false
    }
  },

  buildUserProfilePayload(user = this.data.userProfile || {}) {
    if (!user || typeof user !== 'object') return {}

    const payload = {}
    const username = String(user.username || '').trim()
    const gender = String(user.gender || '').trim()
    const age = Number(user.age || 0)
    const heightCm = Number(user.height_cm || 0)
    const weightKg = Number(user.weight_kg || 0)
    const loginType = String(user.login_type || '').trim()
    const role = String(user.role || '').trim()

    if (username) payload.username = username
    if (gender) payload.gender = gender
    if (age > 0) payload.age = age
    if (heightCm > 0) payload.height_cm = heightCm
    if (weightKg > 0) payload.weight_kg = weightKg
    if (loginType) payload.login_type = loginType
    if (role) payload.role = role
    return payload
  },

  updateQuota(quota = {}, user = this.data.userProfile) {
    if (!user) return
    const nextUser = {
      ...user,
      ai_remaining: quota.remaining,
      ai_ask_count: quota.ai_ask_count,
      role: quota.role || user.role
    }
    this.setData({
      userProfile: nextUser,
      quotaText: resolveQuotaText(nextUser),
      quotaClass: resolveQuotaClass(nextUser)
    })
    const app = getApp()
    if (app && app.applyUserSession) app.applyUserSession(nextUser)
  },

  canAskQuestion() {
    const user = this.data.userProfile
    if (!user) return false
    if (user.role === 'coach' || user.role === 'vip' || user.role === 'admin') return true
    return Number(user.ai_remaining || 0) > 0
  },

  showQuotaBlocked() {
    wx.showModal({
      title: '次数已用完',
      content: '普通用户 AI 提问仅可使用 3 次，升级为 VIP 用户可开放更多次数。',
      showCancel: false
    })
  },

  scrollToLatest() {
    const messages = this.data.messages || []
    if (!messages.length) return
    this.setData({ scrollIntoView: messages[messages.length - 1].id })
  },

  appendMessage(message) {
    const messages = [...this.data.messages, message]
    this.setData({ messages }, () => this.scrollToLatest())
  },

  updateSuggestions(suggestions = []) {
    const merged = []
    suggestions.concat(DEFAULT_SUGGESTIONS).forEach((item) => {
      const question = String(item || '').trim()
      if (question && !merged.includes(question)) merged.push(question)
    })
    this.setData({ suggestions: merged.slice(0, 4) })
  },

  buildHistoryPayload() {
    return this.data.messages.slice(-6).map((item) => ({
      role: item.role,
      content: item.content
    }))
  },

  onInput(e) {
    this.setData({ inputValue: String(e.detail.value || '').slice(0, 300) })
  },

  useSuggestion(e) {
    const question = String((e.currentTarget.dataset && e.currentTarget.dataset.question) || '').trim()
    if (!question) return
    this.submitQuestion(question, 'suggestion')
  },

  async sendCurrentInput() {
    const question = String(this.data.inputValue || '').trim()
    if (!question) {
      wx.showToast({ title: '请输入问题', icon: 'none' })
      return
    }
    await this.submitQuestion(question, 'text')
  },

  async submitQuestion(question, source = 'text') {
    const normalizedQuestion = String(question || '').trim()
    if (!normalizedQuestion || this.data.sending) return
    if (!this.canAskQuestion()) {
      this.showQuotaBlocked()
      return
    }

    const history = this.buildHistoryPayload()
    this.appendMessage(createMessage('user', normalizedQuestion, { source }))
    this.setData({ inputValue: '', sending: true })

    try {
      const response = await API.coachChat({
        question: normalizedQuestion,
        history,
        user_id: this.resolveCurrentUserId(),
        user_profile: this.buildUserProfilePayload(),
        source
      })

      this.appendMessage(createMessage('assistant', response.answer || '暂时没有生成可用回答，请稍后再试。', {
        knowledgeCards: response.knowledge_cards || []
      }))
      this.updateSuggestions(response.suggested_questions || [])
      if (response.quota) this.updateQuota(response.quota)
    } catch (error) {
      const quota = error && error.response && error.response.quota
      if (quota) this.updateQuota(quota)
      if (Number(error && error.statusCode) === 403) {
        this.showQuotaBlocked()
      } else {
        const message = formatErrorMessage(error, '教练暂时不在线，稍等一下再试。')
        this.appendMessage(createMessage('assistant', `抱歉，这次没有成功拿到回复。\n${message}`))
      }
    } finally {
      this.setData({ sending: false }, () => this.scrollToLatest())
    }
  }
})