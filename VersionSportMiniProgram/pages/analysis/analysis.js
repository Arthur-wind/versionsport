const API = require('../../utils/api.js')
const { exerciseLabelMap, scoreLabelMap, scoreOrder } = require('../../utils/exercises.js')

function padTimePart(value) {
  return String(Number(value) || 0).padStart(2, '0')
}

function formatMonthDayTime(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''

  const matched = raw.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T\s](\d{1,2}):(\d{1,2})/)
  if (matched) {
    return `${padTimePart(matched[2])}-${padTimePart(matched[3])}-${padTimePart(matched[4])}-${padTimePart(matched[5])}`
  }

  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T')
  const target = new Date(normalized)
  if (Number.isNaN(target.getTime())) return raw

  return `${padTimePart(target.getMonth() + 1)}-${padTimePart(target.getDate())}-${padTimePart(target.getHours())}-${padTimePart(target.getMinutes())}`
}

Page({
  data: {
    pageMode: 'result',
    text: {
      empty: '暂无建议',
      resultMissing: '没有结果可以看',
      defaultFeedback: '动作完成情况良好',
      videoType: '视频上传',
      imageType: '图片上传',
      totalScore: '总分',
      noSave: '没有可保存的结果',
      saved: '已保存',
      scoreLabel: '动作得分',
      exerciseLabel: '运动类型',
      methodLabel: '分析方式',
      countLabel: '动作次数',
      feedbackLabel: '改进建议',
      pointUnit: '分',
      back: '返回',
      save: '保存结果'
    },
    payload: null,
    mainScore: 0,
    exerciseLabel: '--',
    resultTypeLabel: '--',
    countValue: 0,
    showCount: false,
    feedbackText: '暂无建议',
    feedbackHtml: '<p>暂无建议</p>',
    scoreItems: [],
    analyzedImage: '',
    analyzedImagePath: '',
    imageFrames: [],
    imageFramePaths: [],

    currentUser: null,
    coachRole: 'normal',
    coachTitle: '我的教练',
    coachSubtitle: 'VIP 用户可绑定私人教练进行一对一辅导。',
    blockedMessage: '升级为vip后才可进入',
    pendingRequest: null,
    showCoachCards: false,
    coachCards: [],
    pendingRequests: [],
    activeStudents: [],
    chatTarget: null,
    chatMessages: [],
    chatInput: '',
    studentSummary: null,
    recentRecords: [],
    loadingCoachArea: false,
    loadingChat: false,
    sendingChat: false
  },

  onLoad(options = {}) {
    if (options.mode === 'coach') {
      this.setData({ pageMode: 'coach' })
      this.loadCoachMode()
      return
    }

    const payload = wx.getStorageSync('analysisResultPayload') || null
    if (!payload || !payload.result) {
      this.setData({ pageMode: 'coach' })
      this.loadCoachMode()
      return
    }
    this.normalizePayload(payload)
  },

  onShow() {
    if (this.data.pageMode !== 'coach' || !this.data.currentUser) return
    if (this.data.coachRole === 'coach') {
      this.loadCoachDashboard()
      return
    }
    if (this.data.coachRole === 'vip') {
      this.loadVipCoachState(this.data.showCoachCards)
    }
  },
  onUnload() {
    this.stopChatPolling()
  },

  async loadCoachMode() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      wx.showModal({
        title: '请先登录',
        content: '登录后才可进入教练或学员专属入口。',
        showCancel: false,
        success: () => wx.redirectTo({ url: '/pages/login/login' })
      })
      return
    }

    this.setData({ loadingCoachArea: true })
    try {
      const user = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
      const role = (user && user.role) || 'normal'
      const coachTitle = role === 'coach' ? '我的学员' : '我的教练'
      const coachSubtitle = role === 'coach'
        ? ''
        : 'VIP 用户可绑定私人教练并获得一对一辅助练习特权。'

      wx.setNavigationBarTitle({ title: coachTitle })
      this.setData({ currentUser: user, coachRole: role, coachTitle, coachSubtitle })

      if (role === 'normal') {
        this.setData({ loadingCoachArea: false, blockedMessage: '升级为vip后才可进入' })
        return
      }

      if (role === 'coach') {
        await this.loadCoachDashboard()
        return
      }

      await this.loadVipCoachState(false)
    } catch (error) {
      wx.showToast({ title: error.message || '加载失败', icon: 'none' })
    } finally {
      this.setData({ loadingCoachArea: false })
    }
  },

  async loadVipCoachState(forceLoadCards = false) {
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!userId) return

    const status = await API.getCoachBindingStatus(userId)
    const activeBinding = status.active_binding || null
    const targetUser = activeBinding && activeBinding.target_user
      ? {
          ...activeBinding.target_user,
          avatarUrl: API.resolveMediaUrl(activeBinding.target_user.avatar_url || activeBinding.target_user.avatarUrl)
        }
      : null

    this.setData({
      pendingRequest: status.pending_request || null,
      chatTarget: targetUser,
      studentSummary: activeBinding && activeBinding.student_summary ? activeBinding.student_summary : null,
      recentRecords: activeBinding && activeBinding.recent_records ? this.normalizeRecentRecords(activeBinding.recent_records) : []
    })

    if (targetUser) return
    if (forceLoadCards || this.data.showCoachCards) {
      await this.loadCoachCards()
    }
  },
  async loadCoachCards() {
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!userId) return
    const response = await API.getCoachCards(userId)
    this.setData({ coachCards: response.cards || [], showCoachCards: true })
  },

  async toggleCoachCards() {
    if (this.data.showCoachCards) {
      this.setData({ showCoachCards: false })
      return
    }
    await this.loadCoachCards()
  },

  async requestCoachBinding(e) {
    const coachId = Number(e.currentTarget.dataset.coachId || 0)
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!coachId || !userId) return

    try {
      const response = await API.requestCoachBinding({ student_id: userId, coach_id: coachId })
      wx.showToast({ title: response.message || '申请已提交', icon: 'success' })
      await this.loadVipCoachState(true)
    } catch (error) {
      wx.showToast({ title: error.message || '申请失败', icon: 'none' })
    }
  },
  viewCoachDetail(e) {
    const coachId = Number(e.currentTarget.dataset.coachId || 0)
    const viewerId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!coachId) return
    wx.navigateTo({ url: `/pages/coach-detail/coach-detail?coach_id=${coachId}&viewer_id=${viewerId || 0}` })
  },
  normalizeRecentRecords(records = []) {
    return records.map((item) => {
      const displayCreatedAt = formatMonthDayTime(item.created_at)
      return {
        ...item,
        exercise_name: exerciseLabelMap[item.exercise_type] || item.exercise_type || '未知动作',
        display_created_at: displayCreatedAt,
        record_meta_prefix: displayCreatedAt ? `${displayCreatedAt} · ` : ''
      }
    })
  },

  async loadCoachDashboard() {
    const coachId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!coachId) return
    const response = await API.getCoachDashboard(coachId)
    this.setData({
      pendingRequests: (response.pending_requests || []).map((item) => ({
        ...item,
        display_created_at: formatMonthDayTime(item.created_at)
      })),
      activeStudents: (response.active_students || []).map((item) => ({
        ...item,
        display_accepted_at: formatMonthDayTime(item.accepted_at),
        recent_records: this.normalizeRecentRecords(item.recent_records || [])
      }))
    })
  },

  async respondBindRequest(e) {
    const requestId = Number(e.currentTarget.dataset.requestId || 0)
    const action = String(e.currentTarget.dataset.action || '').trim()
    const coachId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!requestId || !coachId || !action) return

    try {
      const response = await API.respondCoachBinding({ coach_id: coachId, request_id: requestId, action })
      wx.showToast({ title: response.message || '处理成功', icon: 'success' })
      await this.loadCoachDashboard()
    } catch (error) {
      wx.showToast({ title: error.message || '处理失败', icon: 'none' })
    }
  },

  openBindingChat() {
    const targetUserId = Number(this.data.chatTarget && this.data.chatTarget.id)
    if (!targetUserId) return
    wx.navigateTo({ url: `/pages/coach-chat/coach-chat?target_user_id=${targetUserId}` })
  },

  openStudentChat(e) {
    const targetUserId = Number(e.currentTarget.dataset.studentId || 0)
    if (!targetUserId) return
    wx.navigateTo({ url: `/pages/coach-chat/coach-chat?target_user_id=${targetUserId}` })
  },
  async loadChatRoom(targetUserId, startPolling = true) {
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!userId || !targetUserId) return

    this.setData({ loadingChat: true })
    try {
      const response = await API.getCoachChatMessages(userId, targetUserId)
      const messages = (response.messages || []).map((item) => ({
        ...item,
        media_url: API.resolveMediaUrl(item.media_url)
      }))
      this.setData({
        chatTarget: response.peer_profile || null,
        chatMessages: messages,
        studentSummary: response.student_summary || null,
        recentRecords: response.recent_records || []
      })
      if (startPolling) this.startChatPolling(targetUserId)
    } catch (error) {
      wx.showToast({ title: error.message || '加载聊天失败', icon: 'none' })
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
    if (this.chatTimer) {
      clearInterval(this.chatTimer)
      this.chatTimer = null
    }
  },

  async backFromChat() {
    this.stopChatPolling()
    this.setData({ chatTarget: null, chatMessages: [], chatInput: '', studentSummary: null, recentRecords: [] })
    if (this.data.coachRole === 'coach') {
      await this.loadCoachDashboard()
      return
    }
    await this.loadVipCoachState(true)
  },

  onChatInput(e) {
    this.setData({ chatInput: String(e.detail.value || '').slice(0, 300) })
  },

  async sendTextMessage() {
    if (this.data.sendingChat || !this.data.chatTarget) return
    const content = String(this.data.chatInput || '').trim()
    if (!content) {
      wx.showToast({ title: '请输入消息内容', icon: 'none' })
      return
    }
    await this.sendChatPayload({ content, message_type: 'text' })
    this.setData({ chatInput: '' })
  },

  async sendChatPayload(extraPayload = {}) {
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    const targetUserId = Number(this.data.chatTarget && this.data.chatTarget.id)
    if (!userId || !targetUserId) return

    this.setData({ sendingChat: true })
    try {
      await API.sendCoachChatMessage({
        sender_id: userId,
        receiver_id: targetUserId,
        ...extraPayload
      })
      await this.loadChatRoom(targetUserId, false)
    } catch (error) {
      wx.showToast({ title: error.message || '发送失败', icon: 'none' })
    } finally {
      this.setData({ sendingChat: false })
    }
  },

  chooseChatImage() {
    if (!this.data.chatTarget) return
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
          wx.showToast({ title: error.message || '图片发送失败', icon: 'none' })
        }
      }
    })
  },

  chooseChatVideo() {
    if (!this.data.chatTarget) return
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
          wx.showToast({ title: error.message || '视频发送失败', icon: 'none' })
        }
      }
    })
  },

  async requestLiveGuide() {
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    const coachId = Number(this.data.chatTarget && this.data.chatTarget.id)
    if (!userId || !coachId) return

    try {
      const response = await API.requestLiveGuidance({ student_id: userId, coach_id: coachId })
      wx.showModal({
        title: '已发起实时指导',
        content: `${response.message || '已向教练发起实时指导请求'}\n\n接下来将打开实时训练页，你可以边训练边在聊天中接收教练纠正。`,
        showCancel: false,
        success: () => wx.navigateTo({ url: '/pages/realtime/realtime' })
      })
      await this.loadChatRoom(coachId, false)
    } catch (error) {
      wx.showToast({ title: error.message || '发起失败', icon: 'none' })
    }
  },

  previewChatImage(e) {
    const url = String((e.currentTarget.dataset && e.currentTarget.dataset.url) || '').trim()
    if (!url) return
    wx.previewImage({ current: url, urls: [url] })
  },

  formatRecordMeta(item = {}) {
    return `${item.exercise_type || '动作'} · ${item.score || 0} 分 · ${item.duration_minutes || 0} 分钟`
  },

  normalizePayload(payload) {
    const result = payload.result || {}
    const isVideo = !!result.summary
    const mainScore = isVideo ? Math.round((result.summary && result.summary.avg_score) || 0) : Math.round(result.score || 0)
    const countValue = isVideo ? ((result.summary && result.summary.final_count) || 0) : (result.count || 0)
    const defaultFeedback = isVideo
      ? ((result.summary && result.summary.most_common_feedback) || this.data.text.defaultFeedback)
      : (result.feedback || this.data.text.defaultFeedback)
    const feedbackText = String(result.ai_feedback || defaultFeedback || '').slice(0, 220)
    const detailedScores = this.getDetailedScores(result, isVideo)
    const resultTypeLabel = payload.uploadType === 'video'
      ? this.data.text.videoType
      : payload.uploadType === 'image'
        ? this.data.text.imageType
        : '--'

    // 提取分析图像：视频用封面/首帧，图片用 processed_image
    let analyzedImage = ''
    let imageFrames = []
    if (isVideo) {
      analyzedImage = result.video_cover || payload.videoCoverBase64 || ''
      imageFrames = (result.frames || []).map(f => f.processed_image || '').filter(Boolean)
      if (!analyzedImage && imageFrames.length > 0) {
        analyzedImage = imageFrames[0]
      }
    } else {
      analyzedImage = result.original_image || result.processed_image || ''
    }

    // 将 base64/dataURI 转换为临时文件路径，避免小程序渲染层无法加载
    const analyzedImagePath = this.base64ToTempPath(analyzedImage)
    const imageFramePaths = imageFrames.map(f => this.base64ToTempPath(f)).filter(Boolean)

    wx.setNavigationBarTitle({ title: '动作评估' })
    this.setData({
      pageMode: 'result',
      payload,
      mainScore,
      exerciseLabel: exerciseLabelMap[payload.exerciseType] || payload.exerciseType || '--',
      resultTypeLabel,
      countValue,
      showCount: isVideo,
      feedbackText,
      feedbackHtml: this.markdownToHtml(feedbackText),
      scoreItems: this.buildScoreItems(detailedScores, mainScore),
      analyzedImage,
      analyzedImagePath,
      imageFrames,
      imageFramePaths
    })
  },

  escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  },

  inlineMarkdown(text) {
    let out = this.escapeHtml(text)
    out = out.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    out = out.replace(/\*(.+?)\*/g, '<em>$1</em>')
    out = out.replace(/`(.+?)`/g, '<code>$1</code>')
    return out
  },

  markdownToHtml(text) {
    const lines = String(text || '').slice(0, 220).split(/\r?\n/)
    let html = ''
    let inList = false

    lines.forEach((line) => {
      const trimmed = String(line || '').trim()
      if (!trimmed) {
        if (inList) {
          html += '</ul>'
          inList = false
        }
        return
      }

      const isList = /^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)
      if (isList) {
        if (!inList) {
          html += '<ul>'
          inList = true
        }
        const body = trimmed.replace(/^[-*]\s+/, '').replace(/^\d+\.\s+/, '')
        html += `<li>${this.inlineMarkdown(body)}</li>`
        return
      }

      if (inList) {
        html += '</ul>'
        inList = false
      }
      html += `<p>${this.inlineMarkdown(trimmed)}</p>`
    })

    if (inList) html += '</ul>'
    return html || `<p>${this.data.text.empty}</p>`
  },

  getDetailedScores(result, isVideo) {
    if (!isVideo) return result.detailed_scores || {}

    const fromSummary = (result.summary && result.summary.detailed_scores_avg) || {}
    if (Object.keys(fromSummary).length > 0) return fromSummary

    const accum = {}
    const counts = {}
    ;(result.frames || []).forEach((frame) => {
      const detailed = frame.detailed_scores || {}
      Object.keys(detailed).forEach((key) => {
        const value = Number(detailed[key])
        if (!Number.isFinite(value)) return
        accum[key] = (accum[key] || 0) + value
        counts[key] = (counts[key] || 0) + 1
      })
    })

    const avg = {}
    Object.keys(accum).forEach((key) => {
      avg[key] = counts[key] ? Number((accum[key] / counts[key]).toFixed(2)) : 0
    })
    return avg
  },

  buildScoreItems(detailedScores, mainScore) {
    const items = []
    scoreOrder.forEach((key) => {
      if (detailedScores[key] === undefined) return
      const score = Math.round(Number(detailedScores[key]) || 0)
      items.push({
        name: scoreLabelMap[key] || key,
        score,
        levelClass: this.getScoreLevelClass(score)
      })
    })
    items.push({
      name: this.data.text.totalScore,
      score: Math.round(Number(mainScore) || 0),
      levelClass: this.getScoreLevelClass(mainScore)
    })
    return items
  },

  getScoreLevelClass(score) {
    if (score >= 90) return 'score-excellent'
    if (score >= 75) return 'score-good'
    if (score >= 60) return 'score-fair'
    return 'score-poor'
  },

  onSaveResult() {
    const { payload } = this.data
    if (!payload || !payload.result) {
      wx.showToast({ title: this.data.text.noSave, icon: 'none' })
      return
    }

    const history = wx.getStorageSync('exerciseHistory') || []
    history.unshift({ id: Date.now(), exerciseType: payload.exerciseType, result: payload.result, timestamp: new Date().toISOString() })
    wx.setStorageSync('exerciseHistory', history.slice(0, 50))

    const todayStats = wx.getStorageSync('todayStats') || { count: 0, duration: 0, avgScore: 0 }
    todayStats.count += 1
    todayStats.avgScore = Math.round((todayStats.avgScore * (todayStats.count - 1) + this.data.mainScore) / todayStats.count)
    wx.setStorageSync('todayStats', todayStats)

    wx.showToast({ title: this.data.text.saved, icon: 'success' })
    setTimeout(() => wx.navigateBack(), 600)
  },

  previewFrame(e) {
    const url = String((e.currentTarget.dataset && e.currentTarget.dataset.url) || '').trim()
    if (!url) return
    wx.previewImage({ current: url, urls: [url] })
  },

  onBack() {
    wx.navigateBack()
  },

  base64ToTempPath(dataUriOrBase64) {
    if (!dataUriOrBase64) return ''
    try {
      let base64Str = dataUriOrBase64
      // 去掉 data URI 前缀，提取纯 base64
      const match = dataUriOrBase64.match(/^data:image\/[a-z]+;base64,(.+)$/i)
      if (match) {
        base64Str = match[1]
      }
      // 兼容旧版基础库：优先使用 wx.base64ToArrayBuffer
      let buffer
      if (typeof wx.base64ToArrayBuffer === 'function') {
        buffer = wx.base64ToArrayBuffer(base64Str)
      } else {
        // 降级：手动解码
        const chars = atob(base64Str)
        buffer = new ArrayBuffer(chars.length)
        const view = new Uint8Array(buffer)
        for (let i = 0; i < chars.length; i++) {
          view[i] = chars.charCodeAt(i)
        }
      }
      const filePath = `${wx.env.USER_DATA_PATH}/analysis_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`
      const fs = wx.getFileSystemManager()
      fs.writeFileSync(filePath, buffer, 'binary')
      return filePath
    } catch (e) {
      console.error('base64ToTempPath failed:', e)
      return ''
    }
  }
})




