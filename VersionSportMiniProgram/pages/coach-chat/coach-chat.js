const API = require('../../utils/api.js')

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

function getNavMetrics() {
  try {
    const info = wx.getSystemInfoSync()
    return {
      statusBarHeight: Number(info.statusBarHeight || 20),
      navBarHeight: 44
    }
  } catch (error) {
    return {
      statusBarHeight: 20,
      navBarHeight: 44
    }
  }
}

function normalizeExerciseName(type, name) {
  return EXERCISE_NAME_MAP[type] || name || type || '未知动作'
}

Page({
  data: {
    text: {
      empty: '还没聊过天',
      inputPlaceholder: '说点什么...',
      loading: '加载对话中...',
      inputRequired: '说句话吧',
      loadFailed: '加载失败，下拉重试',
      sendFailed: '没发出去，重试一下',
      imageFailed: '图片没发出去',
      videoFailed: '视频没发出去',
      audioFailed: '语音没发出去',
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
    pageTitle: '聊天中',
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

  async onLoad(options = {}) {
    const targetUserId = Number(options.target_user_id || 0)
    const metrics = getNavMetrics()
    this.setData({
      targetUserId,
      statusBarHeight: metrics.statusBarHeight,
      navBarHeight: metrics.navBarHeight
    })
    this.initMediaTools()

    if (!targetUserId) {
      wx.showToast({ title: '目标用户不存在', icon: 'none' })
      setTimeout(() => this.handleBack(), 300)
      return
    }

    await this.bootstrapChat(targetUserId)
  },

  onShow() {
    if (!this.data.targetUserId || !this.data.currentUser) return
    this.startChatPolling(this.data.targetUserId)
    this.loadChatRoom(this.data.targetUserId, false)
  },

  onHide() {
    this.stopChatPolling()
    this.stopAudioPlayback()
  },

  onUnload() {
    this.stopChatPolling()
    this.stopAudioPlayback()
    this.destroyMediaTools()
  },

  initMediaTools() {
    this.voiceRecordStartedAt = 0
    this.voiceRecordCanceled = false

    try {
      this.recorderManager = wx.getRecorderManager()
      if (this.recorderManager) {
        this.setData({ recorderSupported: true })
        this.recorderManager.onStop((res = {}) => {
          const durationMs = Math.max(
            Number(res.duration || 0),
            this.voiceRecordStartedAt ? Date.now() - this.voiceRecordStartedAt : 0
          )
          this.handleRecordedVoice(String(res.tempFilePath || '').trim(), durationMs)
        })
        this.recorderManager.onError(() => {
          this.setData({ isRecordingVoice: false })
          wx.showToast({ title: this.data.text.recordFailed, icon: 'none' })
        })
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
    this.audioContext = null
    this.recorderManager = null
  },

  handleBack() {
    wx.navigateBack({
      fail: () => wx.switchTab({ url: '/pages/exercise/exercise' })
    })
  },

  async bootstrapChat(targetUserId) {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      wx.showModal({
        title: '请先登录',
        content: '登录后才可进入教练对话。',
        showCancel: false,
        success: () => wx.redirectTo({ url: '/pages/login/login' })
      })
      return
    }

    try {
      const user = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
      const coachRole = (user && user.role) || 'normal'
      this.setData({ currentUser: user, coachRole })
      await this.loadChatRoom(targetUserId, true)
    } catch (error) {
      wx.showToast({ title: error.message || this.data.text.loadFailed, icon: 'none' })
    }
  },

  normalizeTargetUser(user = {}) {
    const avatarSource = user.avatarUrl || user.avatar_url || ''
    return {
      ...user,
      username: user.username || user.nickname || '聊天对象',
      avatarUrl: API.resolveMediaUrl(avatarSource) || '/images/icons/default.png'
    }
  },

  formatMessageTime(value) {
    const raw = String(value || '').trim()
    if (!raw) return ''
    const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T')
    const target = new Date(normalized)
    if (Number.isNaN(target.getTime())) return raw.slice(11, 16) || raw
    const hours = String(target.getHours()).padStart(2, '0')
    const minutes = String(target.getMinutes()).padStart(2, '0')
    return `${hours}:${minutes}`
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
      previewItems: previewItems.map((item) => ({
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

  normalizeMessages(messages = []) {
    return messages
      .filter((item) => this.shouldDisplayMessage(item))
      .map((item) => {
        const messageType = String(item.message_type || '').trim()
        return {
          ...item,
          anchorId: `msg-${item.id}`,
          media_url: API.resolveMediaUrl(item.media_url),
          timeText: this.formatMessageTime(item.created_at),
          planMeta: messageType === 'plan' ? this.normalizePlanMetadata(item.metadata || {}) : null,
          audioMeta: messageType === 'audio' ? this.normalizeAudioMetadata(item.metadata || {}) : null
        }
      })
  },

  scrollToBottom(messages = this.data.chatMessages) {
    const last = messages[messages.length - 1]
    this.setData({ scrollIntoView: last ? last.anchorId : '' })
  },

  async loadChatRoom(targetUserId, restartPolling = true) {
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!userId || !targetUserId) return

    this.setData({ loadingChat: !this.data.chatMessages.length })
    try {
      const response = await API.getCoachChatMessages(userId, targetUserId)
      const messages = this.normalizeMessages(response.messages || [])
      const chatTarget = this.normalizeTargetUser(response.peer_profile || {})

      this.setData({
        pageTitle: chatTarget.username || '教练对话',
        chatTarget,
        chatMessages: messages
      }, () => this.scrollToBottom(messages))

      if (restartPolling) this.startChatPolling(targetUserId)
    } catch (error) {
      wx.showToast({ title: error.message || this.data.text.loadFailed, icon: 'none' })
    } finally {
      this.setData({ loadingChat: false })
    }
  },

  startChatPolling(targetUserId) {
    this.stopChatPolling()
    this.chatTimer = setInterval(() => {
      this.loadChatRoom(targetUserId, false)
    }, 5000)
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
    if (this.data.isRecordingVoice) return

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
      wx.showToast({ title: this.data.text.recordFailed, icon: 'none' })
    }
  },

  stopVoiceRecord() {
    if (!this.data.isRecordingVoice || !this.recorderManager) return
    this.setData({ isRecordingVoice: false })
    try {
      this.recorderManager.stop()
    } catch (error) {}
  },

  cancelVoiceRecord() {
    if (!this.data.isRecordingVoice || !this.recorderManager) return
    this.voiceRecordCanceled = true
    this.setData({ isRecordingVoice: false })
    try {
      this.recorderManager.stop()
    } catch (error) {}
  },

  async handleRecordedVoice(filePath, durationMs) {
    if (this.voiceRecordCanceled || !filePath) return
    if (durationMs < 600) {
      wx.showToast({ title: this.data.text.recordShort, icon: 'none' })
      return
    }

    try {
      const upload = await API.uploadCoachChatMedia(this.data.currentUser.id, filePath, 'file')
      await this.sendChatPayload({
        message_type: 'audio',
        media_url: upload.media_url,
        metadata: {
          duration_seconds: Math.max(1, Math.round(durationMs / 1000))
        }
      })
    } catch (error) {
      wx.showToast({ title: error.message || this.data.text.audioFailed, icon: 'none' })
    }
  },

  async sendTextMessage() {
    if (this.data.sendingChat || !this.data.chatTarget) return
    const content = String(this.data.chatInput || '').trim()
    if (!content) {
      wx.showToast({ title: this.data.text.inputRequired, icon: 'none' })
      return
    }

    await this.sendChatPayload({ content, message_type: 'text' })
    this.setData({ chatInput: '', canSendText: false })
  },

  async sendChatPayload(extraPayload = {}) {
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    const targetUserId = Number(this.data.chatTarget && this.data.chatTarget.id)
    if (!userId || !targetUserId) return

    this.setData({ sendingChat: true, showMorePanel: false })
    try {
      await API.sendCoachChatMessage({
        sender_id: userId,
        receiver_id: targetUserId,
        ...extraPayload
      })
      await this.loadChatRoom(targetUserId, false)
    } catch (error) {
      wx.showToast({ title: error.message || this.data.text.sendFailed, icon: 'none' })
    } finally {
      this.setData({ sendingChat: false })
    }
  },

  chooseChatImage() {
    if (!this.data.chatTarget) return
    this.setData({ showMorePanel: false })
    wx.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: async (res) => {
        const filePath = (res.tempFilePaths && res.tempFilePaths[0]) || ''
        if (!filePath) return
        try {
          const upload = await API.uploadCoachChatMedia(this.data.currentUser.id, filePath, 'image')
          await this.sendChatPayload({ message_type: 'image', media_url: upload.media_url })
        } catch (error) {
          wx.showToast({ title: error.message || this.data.text.imageFailed, icon: 'none' })
        }
      }
    })
  },

  chooseChatVideo() {
    if (!this.data.chatTarget) return
    this.setData({ showMorePanel: false })
    wx.chooseVideo({
      sourceType: ['album', 'camera'],
      maxDuration: 30,
      compressed: true,
      success: async (res) => {
        const filePath = res.tempFilePath || ''
        if (!filePath) return
        try {
          const upload = await API.uploadCoachChatMedia(this.data.currentUser.id, filePath, 'video')
          await this.sendChatPayload({ message_type: 'video', media_url: upload.media_url })
        } catch (error) {
          wx.showToast({ title: error.message || this.data.text.videoFailed, icon: 'none' })
        }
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
      const response = await API.requestLiveGuidance({ student_id: userId, coach_id: coachId })
      wx.showModal({
        title: '已发起实时指导',
        content: `${response.message || '已向教练发起实时指导请求'}\n\n接下来将打开实时训练页面，你可以边训练边接收教练建议。`,
        showCancel: false,
        success: () => wx.navigateTo({ url: '/pages/realtime/realtime' })
      })
      await this.loadChatRoom(coachId, false)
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
      const response = await API.getTrainingPlanHome(userId)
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
      const previewItems = items.slice(0, 3).map((planItem) => ({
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
      const payload = {
        coach_id: userId,
        student_id: targetUserId,
        title: selected.title,
        note: selected.note,
        plan_date: new Date().toISOString().slice(0, 10),
        items: selected.items || [],
        template_id: selected.id
      }
      await API.shareCoachTrainingPlan(payload)
      wx.hideLoading()
      wx.showToast({ title: '训练计划已发布', icon: 'success' })
      await this.loadChatRoom(targetUserId, false)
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