const layout = require('../../utils/chat-layout.js')
const { resolveMediaUrl } = require('../../utils/media.js')
const { getCoachChatMessages, requestLiveGuidance, sendCoachChatMessage, uploadCoachChatMedia } = require('../../services/coach.js')
const { getTrainingPlanHome, shareCoachTrainingPlan } = require('../../services/training.js')

const EXERCISE_NAME_MAP = {
  squat: '深蹲',
  pushup: '俯卧撑',
  plank: '平板支撑',
  lunge: '弓步蹲',
  jumping_jack: '开合跳',
  shoulder_press: '肩上推举',
  bicep_curl: '二头弯举'
}

function formatDurationLabel(seconds) {
  const total = Math.max(0, Number(seconds || 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const remainSeconds = Math.floor(total % 60)
  if (hours > 0) return `${hours}小时${minutes}分`
  if (minutes > 0) return `${minutes}分钟${remainSeconds > 0 ? `${remainSeconds}秒` : ''}`
  return `${remainSeconds}秒`
}

function formatVoiceDuration(seconds) {
  const total = Math.max(1, Math.round(Number(seconds || 0) || 1))
  return `${total}秒`
}

function normalizeExerciseName(type, name) {
  return EXERCISE_NAME_MAP[type] || name || type || '未知动作'
}

Page({
  data: {
    text: {
      loading: '正在加载对话…',
      sendFailed: '没发出去，重试一下',
      liveFailed: '没连上，重试一下',
      recordFailed: '录音没成功',
      recordShort: '多说两句，太短了',
      recordUnavailable: '这个设备不支持录音'
    },
    targetUserId: 0,
    currentUser: null,
    coachRole: 'normal',
    chatTarget: null,
    chatMessages: [],
    chatInput: '',
    loadingChat: false,
    sendingChat: false,
    scrollIntoView: '',
    pageTitle: '教练对话',
    keyboardHeight: 0,
    capsuleWidth: 104,
    hasUnread: false,
    loadError: false,
    statusBarHeight: 20,
    navBarHeight: 44,
    isVoiceMode: false,
    showMorePanel: false,
    canSendText: false,
    recorderSupported: false,
    isRecordingVoice: false,
    playingAudioId: 0,
    showPlanSelector: false,
    planSelectorTitle: '',
    selectablePlans: []
  },

  goBack: layout.goBack,
  keyboardChanged: layout.keyboardChanged,
  keyboardClosed: layout.keyboardClosed,
  scrollToBottom: layout.scrollToBottom,

  onLoad(options = {}) {
    const targetUserId = Number(options.target_user_id || 0)
    this.setData({ ...layout.navigationMetrics(), targetUserId })
    if (!targetUserId) {
      wx.showToast({ title: '目标用户不存在', icon: 'none' })
      setTimeout(() => this.goBack(), 300)
      return
    }
    this.initMediaTools()
  },

  onShow() {
    if (!this.data.targetUserId) return
    this.visible = true
    return this.retryLoad()
  },

  onHide() {
    this.visible = false
    this.stopChatPolling()
    this.cancelVoiceRecord()
    this.stopAudioPlayback()
  },

  onUnload() {
    this.onHide()
    this.destroyed = true
    this.destroyMediaTools()
  },

  initMediaTools() {
    this.voiceRecordStartedAt = 0
    this.voiceRecordCanceled = false

    try {
      this.recorderManager = wx.getRecorderManager()
      if (this.recorderManager) {
        this.setData({ recorderSupported: true })
        this.recordStopped = (res = {}) => {
          if (!this.voiceRecordStartedAt || this.destroyed) return
          const durationMs = Number(res.duration) || Date.now() - this.voiceRecordStartedAt
          this.voiceRecordStartedAt = 0
          this.setData({ isRecordingVoice: false })
          if (this.visible) this.handleRecordedVoice(String(res.tempFilePath || '').trim(), durationMs)
        }
        this.recordFailed = () => {
          if (!this.voiceRecordStartedAt || this.destroyed) return
          this.voiceRecordStartedAt = 0
          this.setData({ isRecordingVoice: false })
          if (this.visible) wx.showToast({ title: this.data.text.recordFailed, icon: 'none' })
        }
        this.recorderManager.onStop(this.recordStopped)
        this.recorderManager.onError(this.recordFailed)
      }
    } catch (error) {
      this.recorderManager = null
    }

    try {
      this.audioContext = wx.createInnerAudioContext()
      this.audioContext.obeyMuteSwitch = false
      this.audioContext.onEnded(() => this.setData({ playingAudioId: 0 }))
      this.audioContext.onStop(() => this.setData({ playingAudioId: 0 }))
      this.audioContext.onError(() => {
        this.setData({ playingAudioId: 0 })
        wx.showToast({ title: '语音播放失败', icon: 'none' })
      })
    } catch (error) {
      this.audioContext = null
    }
  },

  destroyMediaTools() {
    if (this.audioContext && typeof this.audioContext.destroy === 'function') {
      this.audioContext.destroy()
    }
    if (this.recorderManager) {
      if (this.recorderManager.offStop) this.recorderManager.offStop(this.recordStopped)
      if (this.recorderManager.offError) this.recorderManager.offError(this.recordFailed)
    }
    this.audioContext = null
    this.recorderManager = null
  },

  async retryLoad() {
    const app = getApp()
    if (!app.isLoggedIn()) {
      wx.showModal({
        title: '请先登录',
        content: '登录后才可进入教练对话。',
        showCancel: false,
        success: () => wx.redirectTo({ url: '/pages/login/login' })
      })
      return
    }
    if (!this.data.currentUser) {
      this.setData({ loadingChat: true })
      const user = await app.loadUserProfile(true) || app.globalData.userInfo
      if (!this.visible) return
      if (!user) {
        this.setData({ loadingChat: false, loadError: true })
        return
      }
      this.setData({
        currentUser: { id: user.id, ...layout.avatarFor(user) },
        coachRole: user.role || 'normal'
      })
    }
    this.startChatPolling()
    await this.loadChatRoom()
  },

  resetAvatar(e) {
    const field = e.currentTarget.dataset.self ? 'currentUser' : 'chatTarget'
    this.setData({ [field + '.avatarUrl']: '' })
  },

  shouldDisplayMessage(item = {}) {
    const messageType = String(item.message_type || '').trim()
    const content = String(item.content || '').trim()
    if (messageType !== 'system') return true
    return content !== '已成功建立一对一辅导关系，后续可在聊天中发送文字、图片、视频和实时指导请求。'
  },

  normalizePlanMetadata(metadata = {}) {
    const previewItems = Array.isArray(metadata.items) ? metadata.items : []
    return {
      title: metadata.title || '训练计划',
      planDate: metadata.plan_date || '',
      rewardCoins: Number(metadata.reward_coins || 0),
      totalDurationLabel: formatDurationLabel(metadata.total_duration_seconds || 0),
      previewItems: previewItems.map((item, index) => ({
        index,
        exerciseName: normalizeExerciseName(item.exercise_type, item.exercise_name),
        setCount: Number(item.set_count || 0),
        durationText: formatDurationLabel(item.total_duration_seconds || 0)
      }))
    }
  },

  normalizeAudioMetadata(metadata = {}) {
    const durationSeconds = Math.max(1, Number(metadata.duration_seconds || metadata.duration || 0) || 1)
    return {
      durationSeconds,
      durationLabel: formatVoiceDuration(durationSeconds)
    }
  },

  normalizeMessages(messages, reuseMedia) {
    let previous = null
    return messages.filter((item) => this.shouldDisplayMessage(item)).map((item, index) => {
      const prior = reuseMedia && this.data.chatMessages[index]
      const createdAt = new Date(String(item.created_at || '').replace(' ', 'T'))
      const timeText = layout.messageTime(createdAt, previous)
      previous = createdAt
      return {
        ...item, timeText,
        media_url: prior && prior.id === item.id ? prior.media_url : resolveMediaUrl(item.media_url),
        planMeta: item.message_type === 'plan' ? this.normalizePlanMetadata(item.metadata || {}) : null,
        audioMeta: item.message_type === 'audio' ? this.normalizeAudioMetadata(item.metadata || {}) : null
      }
    })
  },

  trackScroll(e) {
    if (!this.scrollHeight) return
    const { scrollTop, scrollHeight } = e.detail
    this.readingEarlier = scrollHeight - scrollTop - this.scrollHeight > 80
    if (!this.readingEarlier && this.data.hasUnread) this.setData({ hasUnread: false })
  },

  measureScroll() {
    this.createSelectorQuery().select('.chat-scroll').boundingClientRect((rect) => {
      if (rect) this.scrollHeight = rect.height
    }).exec()
  },

  jumpToLatest() {
    this.readingEarlier = false
    if (this.data.hasUnread) this.setData({ hasUnread: false })
    this.scrollToBottom()
  },

  async loadChatRoom(afterSend = false) {
    const { currentUser, targetUserId } = this.data
    if (!currentUser || !targetUserId || (!afterSend && this.loadingRoom)) return
    const request = {}
    this.loadingRoom = request
    try {
      const response = await getCoachChatMessages(currentUser.id, targetUserId)
      if (this.destroyed || this.loadingRoom !== request) return
      const raw = response.messages || []
      const latestId = raw.length ? raw[raw.length - 1].id : 0
      const initial = !this.data.chatTarget
      const changed = initial || latestId !== this.latestId || raw.length !== this.messageCount
      const update = {}
      if (this.data.loadingChat) update.loadingChat = false
      if (this.data.loadError) update.loadError = false
      const target = response.peer_profile || {}
      if (initial || this.peerName !== target.username || this.peerPhoto !== target.avatar_url) {
        this.peerName = target.username
        this.peerPhoto = target.avatar_url
        update.pageTitle = target.username || target.nickname || '教练对话'
        update.chatTarget = { id: targetUserId, username: update.pageTitle, ...layout.avatarFor(target) }
      }

      // Signed media URLs rotate. Keep them stable while a clip is playing.
      const refreshMedia = initial || Date.now() > this.refreshMediaAt
      if (changed || refreshMedia) {
        this.latestId = latestId
        this.messageCount = raw.length
        if (refreshMedia) this.refreshMediaAt = Date.now() + 45 * 60000
        update.chatMessages = this.normalizeMessages(raw, !refreshMedia)
      }
      const follow = afterSend || (changed && !this.readingEarlier)
      if (changed && !follow) update.hasUnread = true
      if (!Object.keys(update).length && !follow) return
      this.setData(update, () => {
        if (initial) this.measureScroll()
        if (follow) this.jumpToLatest()
      })
    } catch (error) {
      if (!this.destroyed && this.loadingRoom === request) {
        this.setData({ loadingChat: false, loadError: true })
      }
    } finally {
      if (this.loadingRoom === request) this.loadingRoom = null
    }
  },

  startChatPolling() {
    this.stopChatPolling()
    this.chatTimer = setInterval(() => this.loadChatRoom(), 5000)
  },

  stopChatPolling() {
    if (!this.chatTimer) return
    clearInterval(this.chatTimer)
    this.chatTimer = null
  },

  closeMorePanel() {
    if (this.data.showMorePanel) {
      this.setData({ showMorePanel: false })
    }
  },

  noop() {},

  onChatInput(e) {
    const chatInput = String(e.detail.value || '').slice(0, 300)
    const canSendText = !!chatInput.trim()
    this.setData({ chatInput, canSendText })
    if (canSendText && this.data.showMorePanel) {
      this.setData({ showMorePanel: false })
    }
  },

  toggleMorePanel() {
    this.setData({
      showMorePanel: !this.data.showMorePanel,
      isVoiceMode: false,
      isRecordingVoice: false
    })
  },

  toggleVoiceMode() {
    if (!this.data.recorderSupported) {
      wx.showToast({ title: this.data.text.recordUnavailable, icon: 'none' })
      return
    }
    this.setData({
      isVoiceMode: !this.data.isVoiceMode,
      showMorePanel: false
    })
  },

  startVoiceRecord() {
    if (!this.recorderManager || this.data.sendingChat) return
    if (this.voiceRecordStartedAt || !this.data.chatTarget) return

    try {
      this.voiceRecordCanceled = false
      this.voiceRecordStartedAt = Date.now()
      this.recorderManager.start({
        duration: 60000,
        sampleRate: 16000,
        numberOfChannels: 1,
        encodeBitRate: 32000,
        format: 'mp3'
      })
      this.setData({ isRecordingVoice: true })
    } catch (error) {
      this.voiceRecordStartedAt = 0
      wx.showToast({ title: this.data.text.recordFailed, icon: 'none' })
    }
  },

  stopVoiceRecord() {
    if (!this.data.isRecordingVoice || !this.recorderManager) return
    this.setData({ isRecordingVoice: false })
    try {
      this.recorderManager.stop()
    } catch (error) { this.voiceRecordStartedAt = 0 }
  },

  cancelVoiceRecord() {
    if (!this.data.isRecordingVoice || !this.recorderManager) return
    this.voiceRecordCanceled = true
    this.setData({ isRecordingVoice: false })
    try {
      this.recorderManager.stop()
    } catch (error) { this.voiceRecordStartedAt = 0 }
  },

  async handleRecordedVoice(filePath, durationMs) {
    if (this.voiceRecordCanceled || !filePath) return
    if (durationMs < 600) {
      wx.showToast({ title: this.data.text.recordShort, icon: 'none' })
      return
    }
    await this.sendChatPayload({
      message_type: 'audio',
      metadata: { duration_seconds: Math.max(1, Math.round(durationMs / 1000)) }
    }, filePath)
  },

  async sendTextMessage() {
    const draft = this.data.chatInput
    const content = draft.trim()
    if (!content || this.data.sendingChat) return
    if (!this.data.chatTarget) {
      wx.showToast({ title: '正在连接，请稍后再发', icon: 'none' })
      return
    }
    const sent = await this.sendChatPayload({ content, message_type: 'text' })
    if (sent && this.data.chatInput === draft && !this.destroyed) {
      this.setData({ chatInput: '', canSendText: false })
    }
  },

  async sendChatPayload(payload, filePath) {
    const { currentUser, chatTarget, sendingChat } = this.data
    if (!currentUser || !chatTarget || sendingChat || this.destroyed) return false
    this.setData({ sendingChat: true, showMorePanel: false })
    try {
      if (filePath) {
        const field = payload.message_type === 'audio' ? 'file' : payload.message_type
        const upload = await uploadCoachChatMedia(currentUser.id, filePath, field)
        if (this.destroyed) return false
        payload.media_url = upload.media_url
      }
      await sendCoachChatMessage({
        sender_id: currentUser.id,
        receiver_id: chatTarget.id,
        ...payload
      })
      if (!this.destroyed) await this.loadChatRoom(true)
      return true
    } catch (error) {
      if (!this.destroyed) wx.showToast({ title: error.message || this.data.text.sendFailed, icon: 'none' })
      return false
    } finally {
      if (!this.destroyed) this.setData({ sendingChat: false })
    }
  },

  chooseChatImage() {
    if (!this.data.chatTarget) return
    this.closeMorePanel()
    wx.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const path = res.tempFilePaths && res.tempFilePaths[0]
        if (path) this.sendChatPayload({ message_type: 'image' }, path)
      }
    })
  },

  chooseChatVideo() {
    if (!this.data.chatTarget) return
    this.closeMorePanel()
    wx.chooseVideo({
      sourceType: ['album', 'camera'],
      maxDuration: 30,
      compressed: true,
      success: (res) => {
        if (res.tempFilePath) this.sendChatPayload({ message_type: 'video' }, res.tempFilePath)
      }
    })
  },

  playAudioMessage(e) {
    const audioId = Number(e.currentTarget.dataset.id || 0)
    const url = String(e.currentTarget.dataset.url || '').trim()
    if (!audioId || !url || !this.audioContext) {
      wx.showToast({ title: '当前无法播放语音', icon: 'none' })
      return
    }

    if (this.data.playingAudioId === audioId) {
      this.stopAudioPlayback()
      return
    }

    this.audioContext.src = url
    this.audioContext.play()
    this.setData({ playingAudioId: audioId })
  },

  stopAudioPlayback() {
    if (this.audioContext) {
      try {
        this.audioContext.stop()
      } catch (error) {}
    }
    if (this.data.playingAudioId) {
      this.setData({ playingAudioId: 0 })
    }
  },

  async requestLiveGuide() {
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    const coachId = Number(this.data.chatTarget && this.data.chatTarget.id)
    if (!userId || !coachId) return

    this.setData({ showMorePanel: false })
    try {
      const response = await requestLiveGuidance({ student_id: userId, coach_id: coachId })
      wx.showModal({
        title: '已发起实时指导',
        content: response.message || '请求已发给教练。你也可以进入实时训练，查看动作反馈。',
        confirmText: '实时训练',
        cancelText: '留在聊天',
        success: ({ confirm }) => {
          if (confirm) wx.navigateTo({ url: '/pages/realtime/realtime' })
        }
      })
      await this.loadChatRoom(true)
    } catch (error) {
      wx.showToast({ title: error.message || this.data.text.liveFailed, icon: 'none' })
    }
  },

  createCoachPlan() {
    if (!['coach', 'admin'].includes(this.data.coachRole)) return
    const targetUserId = Number(this.data.chatTarget && this.data.chatTarget.id)
    if (!targetUserId) return
    this.setData({ showMorePanel: false })
    wx.showActionSheet({
      itemList: ['新建训练计划', '从我的模板选择', '从我的计划选择', '从收藏模板选择'],
      success: (res) => {
        if (res.tapIndex === 0) {
          wx.navigateTo({ url: `/pages/training-plan-editor/training-plan-editor?mode=coach&target_user_id=${targetUserId}` })
        } else {
          this.openPlanSelector(res.tapIndex)
        }
      }
    })
  },

  async openPlanSelector(sourceType) {
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!userId) return

    wx.showLoading({ title: '加载中...' })
    try {
      const response = await getTrainingPlanHome(userId)
      let plans = []
      let selectorTitle = ''
      if (sourceType === 1) {
        plans = (response.templates || []).map((item) => ({ ...item, sourceLabel: '模板' }))
        selectorTitle = '我的模板'
      } else if (sourceType === 2) {
        plans = (response.plans || []).map((item) => ({ ...item, sourceLabel: '计划' }))
        selectorTitle = '我的计划'
      } else {
        plans = (response.favorite_templates || []).map((item) => ({ ...item, sourceLabel: '收藏' }))
        selectorTitle = '收藏模板'
      }
      wx.hideLoading()

      if (!plans.length) {
        wx.showToast({ title: `暂无可用${selectorTitle}`, icon: 'none' })
        return
      }

      this.setData({
        showPlanSelector: true,
        planSelectorTitle: selectorTitle,
        selectablePlans: this.normalizeSelectablePlans(plans)
      })
    } catch (error) {
      wx.hideLoading()
      wx.showToast({ title: '加载失败', icon: 'none' })
    }
  },

  normalizeSelectablePlans(plans = []) {
    return plans.slice(0, 20).map((item) => {
      const totalDurationSeconds = Number(item.total_duration_seconds || 0)
      const items = Array.isArray(item.items) ? item.items : []
      const previewItems = items.slice(0, 3).map((planItem, index) => ({
        index,
        exerciseName: EXERCISE_NAME_MAP[planItem.exercise_type] || planItem.exercise_name || planItem.exercise_type || '动作',
        setCount: Number(planItem.set_count || (Array.isArray(planItem.sets) ? planItem.sets.length : 0) || 0)
      }))
      return {
        id: Number(item.id || 0),
        title: item.title || '未命名计划',
        note: item.note || '',
        items: items,
        itemCount: items.length,
        totalDurationSeconds,
        totalDurationLabel: formatDurationLabel(totalDurationSeconds),
        previewItems,
        templateId: item.sourceLabel === '计划' ? item.template_id : item.id,
        sourceLabel: item.sourceLabel || ''
      }
    })
  },

  closePlanSelector() {
    this.setData({ showPlanSelector: false, selectablePlans: [], planSelectorTitle: '' })
  },

  async shareSelectedPlan(e) {
    const planId = Number(e.currentTarget.dataset.planId || 0)
    const selected = (this.data.selectablePlans || []).find((item) => item.id === planId)
    if (!selected) return

    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    const targetUserId = Number(this.data.chatTarget && this.data.chatTarget.id)
    if (!userId || !targetUserId) return

    const confirmResult = await new Promise((resolve) => {
      wx.showModal({
        title: '发布训练计划',
        content: `确定将《${selected.title}》发布给学员吗？`,
        success: (res) => resolve(res.confirm)
      })
    })
    if (!confirmResult) return

    this.closePlanSelector()
    wx.showLoading({ title: '发布中...' })
    try {
      const today = new Date()
      const payload = {
        coach_id: userId,
        student_id: targetUserId,
        title: selected.title,
        note: selected.note,
        plan_date: [today.getFullYear(), today.getMonth() + 1, today.getDate()].map((n) => String(n).padStart(2, '0')).join('-'),
        items: selected.items || [],
        template_id: selected.templateId || null
      }
      await shareCoachTrainingPlan(payload)
      wx.hideLoading()
      wx.showToast({ title: '训练计划已发布', icon: 'success' })
      await this.loadChatRoom(true)
    } catch (error) {
      wx.hideLoading()
      wx.showToast({ title: error.message || '发布失败', icon: 'none' })
    }
  },

  openPlanCard() {
    const targetTab = ['coach', 'admin'].includes(this.data.coachRole) ? 'shared' : 'plans'
    wx.navigateTo({ url: `/pages/training-plan/training-plan?tab=${targetTab}` })
  },

  previewChatImage(e) {
    const url = String((e.currentTarget.dataset && e.currentTarget.dataset.url) || '').trim()
    if (!url) return
    wx.previewImage({ current: url, urls: [url] })
  }
})
