const { coachChat } = require('../../services/ai-coach.js')
const { coachStatus } = require('../../utils/coach-status.js')
const layout = require('../../utils/chat-layout.js')
const { getToken: getSessionToken } = require('../../core/session.js')

const DEFAULT_SUGGESTIONS = [
  '如何正确做深蹲？',
  '俯卧撑时塌腰怎么办？',
  '平板支撑怎么避免腰酸？',
  '新手一周训练几次比较合适？'
]

const REPLY_SOURCES = { cloud: '云端模型', local_model: '本地模型', guide: '动作指南', records: '我的记录' }

function createMessage(role, content, knowledgeCards = [], source = '') {
  return {
    id: 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
    createdAt: Date.now(),
    role,
    content,
    sourceLabel: REPLY_SOURCES[source] || '',
    knowledgeCards,
    expanded: false,
    error: ''
  }
}

function hasChinese(value) {
  return typeof value === 'string' && /[\u3400-\u9fff]/.test(value)
}

function replyError(error) {
  const code = error && error.code
  if (code === 'NETWORK_TIMEOUT') return '等待回复超时'
  if (code === 'NETWORK_ERROR' || code === 'NETWORK_UNREACHABLE') return '无法连接教练，请检查网络'
  if (code === 'INVALID_DOMAIN' || code === 'TLS_ERROR' || code === 'SERVER_NOT_CONFIGURED') return '教练服务连接配置异常'
  if (error && error.statusCode === 429) return '提问较频繁，请稍等片刻'
  return '暂时没有收到有效的中文回复'
}

function resolveSuggestions(questions = []) {
  const options = (Array.isArray(questions) ? questions : []).filter(hasChinese).map(q => q.trim())
  return Array.from(new Set(options.concat(DEFAULT_SUGGESTIONS))).slice(0, 4)
}

function profileFields(user) {
  return {
    userProfile: user,
    ...layout.avatarFor(user),
    profileName: user.username || user.nickname || '运动伙伴',
    canAsk: true,
    quotaText: coachStatus(user)
  }
}

Page({
  data: {
    messages: [],
    inputValue: '',
    suggestions: DEFAULT_SUGGESTIONS,
    sending: false,
    canSend: false,
    canAsk: false,
    scrollIntoView: '',
    userProfile: null,
    profileName: '运动伙伴',
    quotaText: '正在读取资料…',
    statusBarHeight: 20,
    navBarHeight: 44,
    capsuleWidth: 104,
    keyboardHeight: 0
  },

  goBack: layout.goBack,
  keyboardChanged: layout.keyboardChanged,
  keyboardClosed: layout.keyboardClosed,
  scrollToBottom: layout.scrollToBottom,

  onLoad() {
    this.setData(layout.navigationMetrics())
  },

  async onShow() {
    const app = getApp()
    this.visible = true
    if (!app.isLoggedIn()) {
      wx.showModal({
        title: '请先登录',
        content: '登录后就可以跟教练聊天了。',
        showCancel: false,
        success: () => wx.redirectTo({ url: '/pages/login/login' })
      })
      return
    }

    // Keep this conversation in memory only, for the current sign-in.
    const { userId } = app.globalData
    const sessionToken = getSessionToken()
    const previous = app.coachConversation
    if (!previous || previous.userId !== userId || previous.sessionToken !== sessionToken) {
      app.coachConversation = {
        userId, sessionToken, messages: [], suggestions: DEFAULT_SUGGESTIONS,
        inputValue: '', pending: false
      }
    }

    const conversation = app.coachConversation
    this.conversation = conversation
    conversation.refresh = () => this.renderConversation()
    this.renderConversation()
    if (conversation.pending) return

    // A reply may arrive before the profile refresh. Let the newer quota win.
    const lastMessage = conversation.messages[conversation.messages.length - 1]
    const latest = await app.loadUserProfile(true).catch(() => null)
    if (!this.visible || app.coachConversation !== conversation || conversation.pending) return
    if (lastMessage !== conversation.messages[conversation.messages.length - 1]) return
    const user = latest || app.globalData.userInfo
    if (user) this.setData(profileFields(user))
  },

  onHide() {
    this.visible = false
    if (this.conversation) this.conversation.refresh = null
  },

  onUnload() {
    this.onHide()
  },

  renderConversation() {
    const conversation = this.conversation
    const { inputValue, messages, suggestions, pending } = conversation
    const last = messages[messages.length - 1]
    const rendered = messages.map((item, i) => ({
      ...item,
      timeText: layout.messageTime(item.createdAt, i ? new Date(messages[i - 1].createdAt) : null)
    }))
    this.setData({
      ...profileFields(getApp().globalData.userInfo || {}),
      inputValue, messages: rendered, suggestions,
      sending: pending, canSend: !!inputValue.trim(),
      scrollIntoView: pending ? 'thinking' : last ? last.id : ''
    })
  },

  resetAvatar() {
    this.setData({ avatarUrl: '' })
  },

  clearConversation() {
    const conversation = this.conversation
    wx.showModal({
      title: '开始新对话？',
      content: '当前聊天内容会被清除，之后无法恢复。',
      confirmText: '新对话',
      confirmColor: '#175744',
      success: ({ confirm }) => {
        if (!confirm || conversation.pending) return
        conversation.messages = []
        conversation.suggestions = DEFAULT_SUGGESTIONS
        conversation.inputValue = ''
        this.renderConversation()
      }
    })
  },

  toggleKnowledge(e) {
    const index = this.conversation.messages.findIndex((item) => item.id === e.currentTarget.dataset.id)
    if (index < 0) return
    const item = this.conversation.messages[index]
    item.expanded = !item.expanded
    this.setData({ ['messages[' + index + '].expanded']: item.expanded })
  },

  buildUserProfilePayload(user = this.data.userProfile) {
    const payload = {}
    for (const key of ['username', 'gender', 'login_type', 'role']) {
      if (user[key]) payload[key] = String(user[key]).trim()
    }
    for (const key of ['age', 'height_cm', 'weight_kg']) {
      if (Number(user[key]) > 0) payload[key] = Number(user[key])
    }
    return payload
  },

  updateQuota(quota) {
    const app = getApp()
    const user = app.globalData.userInfo
    if (!user || !quota) return
    app.applyUserSession({
      ...user,
      ai_cloud_enabled: typeof quota.cloud_enabled === 'boolean' ? quota.cloud_enabled : user.ai_cloud_enabled,
      ai_remaining: Number.isInteger(quota.remaining) ? quota.remaining : user.ai_remaining,
      ai_ask_count: Number.isInteger(quota.ai_ask_count) ? quota.ai_ask_count : user.ai_ask_count,
      role: quota.role || user.role
    })
  },

  onInput(e) {
    const inputValue = String(e.detail.value || '').slice(0, 300)
    this.conversation.inputValue = inputValue
    this.setData({ inputValue, canSend: !!inputValue.trim() })
  },

  useSuggestion(e) {
    return this.submitQuestion(e.currentTarget.dataset.question, 'suggestion')
  },

  retryQuestion(e) {
    const failed = this.conversation.messages.find((item) => item.id === e.currentTarget.dataset.id && item.error)
    if (failed) return this.submitQuestion(failed.content, 'text', failed)
  },

  sendCurrentInput() {
    return this.submitQuestion(this.data.inputValue, 'text')
  },

  async submitQuestion(value, source, failed) {
    const question = String(value || '').trim()
    const conversation = this.conversation
    const app = getApp()
    if (!question || !this.data.canAsk || !conversation || conversation.pending || app.coachConversation !== conversation) return

    const history = conversation.messages.filter((item) => !item.error).slice(-6).map(({ role, content }) => ({ role, content }))
    const message = createMessage('user', question)
    conversation.messages = conversation.messages.filter((item) => item !== failed).slice(-78).concat(message)
    if (source === 'text' && !failed) conversation.inputValue = ''
    conversation.pending = true
    this.renderConversation()
    try {
      const response = await coachChat({
        question, history, user_id: Number(conversation.userId),
        user_profile: this.buildUserProfilePayload(), source
      })
      if (app.coachConversation !== conversation) return
      this.updateQuota(response && response.quota)
      if (!response || response.success === false || !hasChinese(response.answer)) {
        message.error = replyError()
        return
      }
      const answer = response.answer.replace(/\\n/g, '\n').trim()
      const cards = Array.isArray(response.knowledge_cards)
        ? response.knowledge_cards.filter(card => card && hasChinese(card.title) && hasChinese(card.summary)) : []
      conversation.messages.push(createMessage('assistant', answer, cards, response.reply_source))
      conversation.suggestions = resolveSuggestions(response.suggested_questions)
    } catch (error) {
      if (app.coachConversation !== conversation) return
      this.updateQuota(error && error.response && error.response.quota)
      message.error = replyError(error)
    } finally {
      conversation.pending = false
      if (app.coachConversation === conversation && conversation.refresh) conversation.refresh()
    }
  }
})
