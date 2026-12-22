const { getCoachBindingStatus, getCoachCards, getCoachDashboard, requestCoachBinding, respondCoachBinding } = require('../../services/coach.js')
const { withAvatarUrl } = require('../../utils/media.js')
const { exerciseLabelMap } = require('../../utils/exercises.js')
const { formReviewText, qualityIssue, retryAdvice, qualityFacts } = require('../../utils/capture-view.js')
const { buildScoreItems, formatMonthDayTime, getDetailedScores, markdownToHtml } = require('../../utils/analysis-result.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')

Page({
  data: {
    pageMode: 'result',
    text: {
      empty: '暂无建议',
      resultMissing: '没有结果可以看',
      videoType: '视频上传',
      imageType: '图片上传',
      totalScore: '总分',
      exerciseLabel: '运动类型',
      methodLabel: '分析方式',
      feedbackLabel: '改进建议',
      pointUnit: '分',
      back: '返回',
      viewHistory: '查看训练记录'
    },
    recordSaved: false,
    qualityWarning: '', qualityDetails: '',
    mainScore: 0,
    exerciseLabel: '--',
    resultTypeLabel: '--',
    countValue: 0,
    showCount: false,
    feedbackHtml: '<p>暂无建议</p>',
    formReview: '',
    scoreItems: [],
    analyzedImagePath: '',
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
    studentSummary: null,
    recentRecords: [],
    loadingCoachArea: false
  },

  onLoad(options = {}) {
    if (options.mode === 'coach') {
      this.setData({ pageMode: 'coach' })
      this.loadCoachMode()
      return
    }

    const app = getApp()
    const payload = app.globalData.analysisResult
    app.globalData.analysisResult = null
    if (!payload || !payload.result) {
      this.setData({ pageMode: 'empty' })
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
    const fs = wx.getFileSystemManager()
    ;(this.analysisImageFiles || []).forEach((filePath) => fs.unlink({ filePath }))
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

    const status = await getCoachBindingStatus(userId)
    const activeBinding = status.active_binding || null
    const targetUser = withAvatarUrl(activeBinding && activeBinding.target_user)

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
    const response = await getCoachCards(userId)
    this.setData({ coachCards: (response.cards || []).map(withAvatarUrl), showCoachCards: true })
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
    const approved = await new Promise(resolve => wx.showModal({
      title: '向这位教练共享资料？',
      content: '申请后，教练可查看你的头像、昵称、已填写的身体资料与近 7 天训练概况，绑定后还可查看近期训练记录。可在「我的 → 隐私与数据」中停止共享。',
      confirmText: '确认申请', confirmColor: '#175744',
      success: result => resolve(result.confirm), fail: () => resolve(false)
    }))
    if (!approved || Number(getApp().globalData.userId) !== userId) return

    try {
      const response = await requestCoachBinding({ student_id: userId, coach_id: coachId })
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
    const response = await getCoachDashboard(coachId)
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
      const response = await respondCoachBinding({ coach_id: coachId, request_id: requestId, action })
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

  normalizePayload(payload) {
    const result = payload.result || {}
    const isVideo = !!result.summary
    const quality = payload.uploadType === 'video' && result.result_quality
    const issue = qualityIssue(quality)
    const referenceOnly = issue && quality.status === 'review'
    const mainScore = Number(isVideo ? result.summary.avg_score : result.score) || 0
    const isHold = isVideo && (result.summary.score_basis === 'hold' || payload.exerciseType === 'plank')
    const countValue = isVideo ? ((result.summary && result.summary.final_count) || 0) : (result.count || 0)
    const defaultFeedback = isVideo ? result.summary.most_common_feedback : result.feedback
    const feedbackText = String(result.ai_feedback || defaultFeedback || '')
    const detailedScores = getDetailedScores(result, isVideo)
    const resultTypeLabel = payload.uploadType === 'video'
      ? this.data.text.videoType
      : payload.uploadType === 'image'
        ? this.data.text.imageType
        : '--'

    const imageFrames = isVideo ? (result.frames || []).map((frame) => frame.processed_image).filter(Boolean) : []
    const step = Math.max(1, Math.ceil(imageFrames.length / 8))
    const imageFramePaths = imageFrames.filter((frame, index) => index % step === 0)
      .map((frame) => this.base64ToTempPath(frame)).filter(Boolean)
    const analyzedImagePath = isVideo
      ? (this.base64ToTempPath(result.video_cover) || imageFramePaths[0] || payload.videoCoverPath || '')
      : this.base64ToTempPath(result.processed_image || result.original_image)

    wx.setNavigationBarTitle({ title: '动作评估' })
    this.setData({
      pageMode: 'result',
      recordSaved: !issue && result.record_saved === true,
      qualityWarning: issue,
      qualityDetails: qualityFacts(quality),
      mainScore: issue ? '—' : mainScore,
      exerciseLabel: exerciseLabelMap[payload.exerciseType] || payload.exerciseType || '--',
      resultTypeLabel,
      scoreLabel: issue ? (referenceOnly ? '需复核' : '不可判') : !isVideo ? '单帧姿势得分' : isHold ? '有效支撑均分' : '已完成动作均分',
      countLabel: referenceOnly ? (isHold ? '参考时长' : '参考次数') : isHold ? '有效支撑时长' : '完成次数',
      countValue: isHold ? countValue + ' 秒' : countValue,
      showCount: isVideo && (!issue || referenceOnly),
      feedbackHtml: markdownToHtml(issue ? retryAdvice(issue) : feedbackText, this.data.text.empty),
      formReview: !issue && isVideo && payload.uploadType === 'video' && result.success === true
        ? formReviewText(result.summary.form_review) : '',
      scoreItems: issue ? [] : buildScoreItems(detailedScores, mainScore, this.data.text.totalScore),
      analyzedImagePath,
      imageFramePaths
    })
  },

  openHistory() {
    wx.redirectTo({ url: this.data.showCount ? '/pages/history/history' : '/pages/record-manage/record-manage' })
  },

  previewFrame(e) {
    const url = String((e.currentTarget.dataset && e.currentTarget.dataset.url) || '').trim()
    if (!url) return
    wx.previewImage({ current: url, urls: [url] })
  },

  onBack() {
    if (getCurrentPages().length > 1) wx.navigateBack()
    else openRootPage(ROOT_ROUTES.exercise)
  },

  base64ToTempPath(dataUriOrBase64) {
    if (!dataUriOrBase64) return ''
    try {
      const base64 = dataUriOrBase64.replace(/^data:image\/[a-z]+;base64,/i, '')
      const filePath = `${wx.env.USER_DATA_PATH}/analysis_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`
      wx.getFileSystemManager().writeFileSync(filePath, base64, 'base64')
      if (!this.analysisImageFiles) this.analysisImageFiles = []
      this.analysisImageFiles.push(filePath)
      return filePath
    } catch (e) {
      return ''
    }
  }
})
