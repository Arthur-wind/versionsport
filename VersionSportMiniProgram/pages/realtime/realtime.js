const { saveExerciseRecord } = require('../../services/records.js')
const { openExerciseSocket } = require('../../utils/websocket.js')
const { exerciseGuideMap, exerciseLabelMap, scoreLabelMap, scoreOrder } = require('../../utils/exercises.js')
const { encodeI420 } = require('../../utils/follow-camera.js')
const { TRIAL_MS, canCalibrate, cycleCue, captureAdvice, retryCue, trialView } = require('../../utils/motion-calibration.js')
const {
  SETTLE_MS, frameInterval, adaptStream, qualityIssue, retryAdvice, recordLatency, qualityFacts,
  samplingView, visibilityLabel, angleLabel, liveFormReview, clearReviewTimer, STALE_FRAME_MS
} = require('../../utils/capture-view.js')
const { getScoreLevelClass } = require('../../utils/analysis-result.js')
const auth = require('../../core/session.js')
const { trackUsage } = require('../../core/tracking.js')
const { hasConsent, setConsent, options: privacyOptions } = require('../../utils/privacy.js')

const RESPONSE_TIMEOUT_MS = 10000
const STAGES = { ready: '准备', open: '展开', closed: '收拢', holding: '保持', adjust: '调整' }
const POSITIONS = {
  squat: { up: '起点', down: '蹲下' },
  lunge: { up: '起点', down: '蹲下' },
  pushup: { up: '撑起', down: '下放' },
  bicep_curl: { up: '伸臂', down: '屈肘' },
  shoulder_press: { up: '推起', down: '回落' }
}

function stopFrames(session) {
  const frames = session.frames
  session.frames = null
  try { if (frames) frames.stop() } catch (error) {}
}

function emptyResult() {
  return {
    trial: false, trialDone: false, trialCount: 0,
    visibility: '', angle: '', sampleRate: null, slowSampling: false, captureLost: false, formReview: '',
    finishing: false, hasResult: false, recordSaved: false, currentScore: '--', scoreItems: [],
    count: 0, holdTime: 0, stage: '--', duration: 0, showPoseScore: false, qualityWarning: '', qualityDetails: ''
  }
}

function cameraMessage(session, frame, captureMs) {
  const { data, width, height } = frame
  const base = { type: 'frame', capture_ms: captureMs, preview: false }
  if (!session.hasFrame) base.settle_v1 = true
  if (session.compact) {
    const packed = encodeI420(frame, session.maxSide)
    return { ...base, encoding: 'i420', width: packed.width, height: packed.height, data: wx.arrayBufferToBase64(packed.bytes) }
  }
  return { ...base, encoding: 'rgba', width, height, data: wx.arrayBufferToBase64(data) }
}

function validScore(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100
}

function scoreItems(scores) {
  return scoreOrder.filter(key => scores && validScore(scores[key])).map(key => ({
    name: scoreLabelMap[key], score: scores[key], levelClass: getScoreLevelClass(scores[key])
  }))
}

function updateSummary(session, message, plank) {
  // 新协议中 null 表示尚无完整成绩。空帧、局部动作或缺字段不能覆盖之前的有效汇总。
  if (Object.prototype.hasOwnProperty.call(message, 'summary')) {
    if (!session.usesSummary) session.summary = null
    session.usesSummary = true
    const summary = message.summary
    if (!summary || !validScore(summary.avg_score) || !Number.isInteger(summary.final_count) ||
        summary.final_count < 1 || !Number.isFinite(summary.duration_seconds) || summary.duration_seconds <= 0) return
    session.summary = {
      score: summary.avg_score,
      count: summary.final_count,
      // 优先使用服务端确认的入账时长。旧版平板只取有效整秒。
      duration: Number.isInteger(message.record_seconds) && message.record_seconds > 0
        ? message.record_seconds : plank ? summary.final_count : Math.max(1, Math.round(summary.duration_seconds)),
      feedback: String(summary.most_common_feedback || '已完成训练').trim(),
      scoreItems: scoreItems(summary.detailed_scores_avg)
    }
    return
  }

  // 旧服务没有 summary 字段，只能沿用逐帧平均。收到过新协议后不再回退。
  if (session.usesSummary || !message.pose_detected || !validScore(message.score)) return
  const count = Math.floor(Number(plank ? message.hold_time || message.count : message.count))
  if (!Number.isFinite(count) || count < 1) return
  session.scoreTotal += message.score
  session.poseFrames++
  session.summary = {
    score: Number((session.scoreTotal / session.poseFrames).toFixed(2)),
    count,
    duration: plank ? count : Math.max(1, Math.round((session.lastSentAt - session.startedAt) / 1000)),
    feedback: String(message.feedback || '已完成训练').trim(),
    scoreItems: []
  }
}

function trackTraining(page, eventName, userId) {
  // 以本次训练的状态变化去重，避免把快速重开的两次训练合并。
  void trackUsage({ eventType: 'training', eventName, pagePath: page.route, expectedUserId: userId, dedupe: false })
}

Page({
  manualUsageActions: ['toggleAnalysis', 'saveTraining', 'enableCamera', 'leaveRealtime', 'openPrivacy',
    'startTrial', 'stopTrial'],

  data: {
    exerciseType: 'squat',
    trialAvailable: false,
    trialOnly: false,
    cameraPosition: 'back',
    cameraEnabled: false,
    cameraUnavailable: false,
    cameraNotice: privacyOptions.find(item => item.key === 'camera').detail,
    loggedIn: false,
    starting: false,
    training: false,
    saving: false,
    ...emptyResult(),
    feedback: '准备开始训练',
    liveConnected: false,
    liveStatus: '实时反馈未连接'
  },

  onLoad(options = {}) {
    const exerciseType = Object.prototype.hasOwnProperty.call(exerciseLabelMap, options.exerciseType)
      ? options.exerciseType : 'squat'
    const guide = exerciseGuideMap[exerciseType]
    const trialAvailable = canCalibrate(exerciseType)
    const trialOnly = options.trialOnly === '1' && trialAvailable
    this.setData({
      trialAvailable, trialOnly,
      ...(trialOnly ? {
        cameraPosition: options.lens === 'back' ? 'back' : 'front',
        liveStatus: '跟练前试做', feedback: cycleCue(exerciseType)
      } : {}),
      exerciseType, name: exerciseLabelMap[exerciseType], framing: guide.camera + ' · ' + guide.framing,
      horizontal: exerciseType === 'plank' || exerciseType === 'pushup'
    })
  },

  onShow() {
    if (this.owner) this.checkOwner()
    this.viewerToken = auth.getToken()
    this.setData({
      loggedIn: !!this.viewerToken,
      cameraEnabled: hasConsent('camera'),
      cameraUnavailable: false
    })
  },

  enableCamera() {
    if (this.viewerToken === null) return
    if (!auth.isLoggedIn()) return wx.navigateTo({ url: '/pages/login/login' })
    if (!auth.isTokenCurrent(this.viewerToken)) return this.onShow()
    if (!setConsent('camera', true)) {
      return wx.showToast({ title: '无法保存授权，请检查本机存储', icon: 'none' })
    }
    this.setData({ cameraEnabled: true, cameraUnavailable: false })
  },

  openPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/privacy' })
  },

  leaveRealtime() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/index/index' }) })
  },

  onHide() {
    this.viewerToken = null
    if (this.session) this.finishTraining('训练已暂停')
    this.setData({ cameraEnabled: false })
  },

  onUnload() {
    this.viewerToken = null
    this.cleanup()
    this.owner = null
    this.savedSummary = null
  },

  checkOwner() {
    if (this.owner && auth.getUserId() === this.owner.userId && auth.isTokenCurrent(this.owner.token)) return true
    this.cleanup()
    this.owner = null
    this.savedSummary = null
    this.setData({
      ...emptyResult(), starting: false, training: false, saving: false, liveConnected: false,
      cameraEnabled: false, loggedIn: auth.isLoggedIn(),
      liveStatus: '登录状态已变更', feedback: '请确认当前账号后重新开始训练'
    })
    return false
  },

  checkCameraConsent() {
    if (hasConsent('camera') && !this.data.cameraUnavailable) return true
    if (this.session) this.finishTraining('实时画面传输已停止')
    this.setData({ cameraEnabled: false })
    return false
  },

  switchCamera() {
    if (this.data.training || this.data.starting || this.data.saving || this.data.trialOnly) return
    this.setData({
      cameraPosition: this.data.cameraPosition === 'back' ? 'front' : 'back',
      ...(this.data.trialDone ? { ...emptyResult(), feedback: this.data.framing, liveStatus: '已切换镜头' } : {})
    })
  },

  startTrial() {
    if (!this.data.trialAvailable || this.data.hasResult || !this.data.cameraEnabled ||
        !auth.isTokenCurrent(this.viewerToken)) return
    return this.startTraining(true)
  },

  stopTrial() {
    if (this.session && this.session.trial) this.finishTraining('已停止试做')
  },

  toggleAnalysis() {
    if (this.data.trialOnly || this.data.trial || this.data.starting || this.data.saving) return
    if (!this.data.training) return this.startTraining()
    const session = this.session
    if (!session || !this.checkOwner() || this.data.finishing) return
    if (!session.pending.length && !session.supportsFinish) return this.finishTraining('训练已结束')

    // 只等待已经发出的帧，收到部分结果时不延长结算截止时间。
    clearTimeout(session.timer)
    clearReviewTimer(session)
    session.deadline = Date.now() + SETTLE_MS
    this.setData({ finishing: true, liveStatus: '正在等待最后一帧反馈', formReview: '', currentScore: '--', scoreItems: [] })
    session.timer = setTimeout(() => {
      if (this.session === session) this.finishTraining('末帧反馈超时，训练已结束')
    }, SETTLE_MS)
    stopFrames(session)
    if (!session.pending.length) this.requestSettlement(session)
  },

  requestSettlement(session) {
    if (!session.supportsFinish) return this.finishTraining('训练已结束')
    if (session.settling) return
    session.settling = true
    this.setData({ liveStatus: '正在确认成绩', currentScore: '--', scoreItems: [] })
    try {
      session.socket.send({
        data: JSON.stringify({ type: 'finish', capture_ms: session.lastCaptureMs }),
        fail: () => this.onSocketFailure(session)
      })
    } catch (error) {
      this.onSocketFailure(session)
    }
  },

  async startTraining(trial = false) {
    if (this.session || this.data.saving || (this.data.trialOnly && !trial)) return
    if (trial && (!this.data.trialAvailable || this.data.hasResult)) return
    const app = getApp()
    if (!app.isLoggedIn()) {
      wx.navigateTo({ url: '/pages/login/login' })
      return
    }
    if (!this.checkCameraConsent()) return

    this.owner = { userId: auth.getUserId(), token: auth.getToken() }
    const session = {
      trial, trialCount: 0,
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      frameInterval: this.data.exerciseType === 'jumping_jack' ? 150 : 300,
      pending: [], compact: false, maxSide: 384, slow: 0, fast: 0,
      scoreTotal: 0,
      poseFrames: 0,
      lastSentAt: null,
      startedAt: 0
    }
    this.session = session
    this.savedSummary = null
    this.setData({
      ...emptyResult(), trial, starting: true, liveStatus: '正在连接实时反馈',
      feedback: trial ? cycleCue(this.data.exerciseType) : this.data.framing
    })

    try {
      await new Promise((resolve, reject) => wx.authorize({ scope: 'scope.camera', success: resolve, fail: reject }))
    } catch (error) {
      if (this.session === session && this.checkOwner()) {
        setConsent('camera', false)
        this.finishTraining('需授权相机后才能开始训练')
        this.setData({ cameraEnabled: false, cameraUnavailable: true })
      }
      return
    }
    if (this.session !== session || !this.checkOwner() || !this.checkCameraConsent()) return
    try {
      session.timer = setTimeout(() => this.onSocketFailure(session), RESPONSE_TIMEOUT_MS)
      session.socket = openExerciseSocket(this.data.exerciseType, session.id, {
        open: () => this.onSocketOpen(session),
        message: (message) => this.onSocketMessage(session, message),
        close: (event) => this.onSocketFailure(session, '', event && event.code),
        error: () => this.onSocketFailure(session)
      })
    } catch (error) {
      this.finishTraining(error.message || '实时反馈连接失败')
    }
  },

  onSocketOpen(session) {
    if (this.session !== session || !this.checkOwner() || !this.data.starting || !this.checkCameraConsent()) return
    clearTimeout(session.timer)
    const camera = wx.createCameraContext()
    if (!camera || typeof camera.onCameraFrame !== 'function' || typeof wx.arrayBufferToBase64 !== 'function') {
      this.finishTraining('当前设备无法读取实时相机画面，请使用微信真机或上传视频')
      return
    }
    this.setData({ starting: false, training: true, liveConnected: true, liveStatus: '等待相机画面' })
    if (session.trial) {
      session.trialDeadline = Date.now() + TRIAL_MS
      session.trialTimer = setTimeout(() => {
        if (this.session === session) this.finishTraining('试做已到 30 秒')
      }, TRIAL_MS)
    }
    try {
      session.frames = camera.onCameraFrame((frame) => this.sendFrame(session, frame))
      session.timer = setTimeout(() => this.onSocketFailure(session, '相机未返回画面，请在手机上重试'), RESPONSE_TIMEOUT_MS)
      session.frames.start({ fail: () => this.onSocketFailure(session, '无法读取相机画面，请检查权限') })
    } catch (error) {
      this.onSocketFailure(session, '无法读取相机画面，请检查权限')
    }
  },

  sendFrame(session, frame) {
    const now = Date.now()
    if (this.session !== session || this.data.finishing || !this.checkOwner() || !this.checkCameraConsent()) return
    if (session.trial && now >= session.trialDeadline) return this.finishTraining('试做已到 30 秒')
    if (session.pending.length >= (session.compact ? 2 : 1)) return
    if (session.lastSentAt !== null && now - session.lastSentAt < session.frameInterval) return
    // 与跟练一致，相机第一张送出画面的采集回调为零点，排除等待相机启动的时间。
    if (session.lastSentAt === null) session.startedAt = now
    session.lastSentAt = now
    const captureMs = Math.max(0, now - session.startedAt)
    session.lastCaptureMs = captureMs
    const elapsed = Math.floor(captureMs / 1000)
    if (!session.trial && elapsed !== this.data.duration) this.setData({ duration: elapsed })

    try {
      const message = cameraMessage(session, frame, captureMs)
      if (!session.hasFrame) {
        session.hasFrame = true
        session.canPack = Math.min(frame.width, frame.height) >= 64 &&
          frame.data.byteLength === frame.width * frame.height * 4
        if (!session.trial) trackTraining(this, 'training_start', this.owner.userId)
      }
      session.pending.push(captureMs)
      if (session.pending.length === 1) this.watchCamera(session)
      session.socket.send({ data: JSON.stringify(message), fail: () => this.onSocketFailure(session) })
    } catch (error) {
      this.onSocketFailure(session, '无法读取相机画面')
    }
  },

  watchCamera(session) {
    clearTimeout(session.timer)
    session.timer = setTimeout(() => this.onSocketFailure(session,
      session.pending.length ? '实时反馈超时，请重试' : '相机未返回画面，请重试'), RESPONSE_TIMEOUT_MS)
  },

  onSocketMessage(session, message) {
    if (this.session !== session || !this.checkOwner() || !message) return
    if (session.trial && !this.checkCameraConsent()) return
    if (session.trial && Date.now() >= session.trialDeadline) return this.finishTraining('试做已到 30 秒')
    if (session.deadline && Date.now() > session.deadline) return this.finishTraining('末帧反馈超时，训练已结束')
    if (message.type === 'final_result') {
      if (session.settling && message.capture_ms === session.lastCaptureMs) this.finishTraining('训练已结束', message)
      return
    }
    if (message.type === 'error') {
      this.onSocketFailure(session, message.message)
      return
    }
    if (message.type !== 'analysis_result' || !session.pending.length) return
    // 可同时有两帧在途。乱序时释放对应位置，不允许较早的累计摘要覆盖新帧。
    const legacy = !session.compact && !session.supportsFinish && !message.supports_finish && message.capture_ms == null
    if (session.trial && legacy) {
      return this.endTrial({ liveStatus: '试做不可用', feedback: '当前服务无法核对采集时间，可以跳过试做。' })
    }
    const index = legacy ? 0 : session.pending.indexOf(message.capture_ms)
    if (index < 0) return
    const [ms] = session.pending.splice(index, 1)
    const latency = Date.now() - session.startedAt - ms
    recordLatency(session, latency)
    if (session.lastDelivered != null && ms <= session.lastDelivered) {
      if (this.data.finishing && !session.pending.length) this.requestSettlement(session)
      return
    }
    session.lastDelivered = ms
    if (message.supports_finish === true) session.supportsFinish = true
    if (message.result_quality) session.quality = message.result_quality
    if (!session.compact && session.canPack && message.supports_i420 === true && message.capture_ms === ms) {
      session.compact = true
      session.frameInterval = session.supportsFinish ? frameInterval(this.data.exerciseType)
        : this.data.exerciseType === 'jumping_jack' ? 75 : 100
    }
    if (session.compact) adaptStream(session, latency)
    if (session.trial) {
      this.watchCamera(session)
      const rate = samplingView(session, ms, this.data.exerciseType, session.quality)
      const slow = rate.slowSampling == null ? this.data.slowSampling : rate.slowSampling
      const view = trialView(session, this.data.exerciseType, message, ms, slow, latency)
      if (view.trialCount === 2) return this.endTrial(view)
      this.setData({ ...rate, ...view, visibility: latency >= STALE_FRAME_MS ? '' : visibilityLabel(message.capture_quality) })
      return
    }
    const plank = this.data.exerciseType === 'plank'
    updateSummary(session, message, plank)
    if (this.data.finishing) {
      if (!session.pending.length) this.requestSettlement(session)
      return
    }
    this.watchCamera(session)
    const summary = session.summary
    const count = summary ? summary.count : 0
    const feedback = String(message.feedback || '').trim()
    const sampling = samplingView(session, ms, this.data.exerciseType, session.quality)
    const advice = captureAdvice(session, this.data.exerciseType, message, ms, latency)
    const warning = qualityIssue(session.quality)
    sampling.qualityWarning = summary ? warning : ''
    const stale = latency >= STALE_FRAME_MS
    const formReview = liveFormReview(this, session, message, latency)
    const visibility = stale ? '' : visibilityLabel(message.capture_quality)
    if (!message.pose_detected || stale) {
      this.setData({
        ...sampling, visibility, formReview, angle: '', captureLost: true,
        currentScore: '--', scoreItems: [], stage: '--', count, holdTime: plank ? count : 0,
        liveStatus: stale ? '反馈延迟' : '调整位置',
        feedback: advice || (stale ? '回传延迟较高，请检查网络' : message.capture_hint || feedback || this.data.framing)
      })
      return
    }

    const showPoseScore = plank || !session.usesSummary
    const score = warning ? null : showPoseScore ? message.score : summary && summary.score
    const positions = POSITIONS[this.data.exerciseType] || {}
    const status = { ready: '起势就绪', tracking: '正在捕捉', adjust: '调整姿势' }
    this.setData({
      ...sampling, visibility, formReview, angle: angleLabel(message.angles), captureLost: false,
      showPoseScore, currentScore: validScore(score) ? score : '--',
      scoreItems: warning ? [] : showPoseScore ? scoreItems(message.detailed_scores) : (summary ? summary.scoreItems : []),
      count, holdTime: plank ? count : 0, stage: positions[message.stage] || STAGES[message.stage] || '--',
      liveStatus: status[message.capture_status] || '实时反馈已连接', feedback: advice || feedback || '请继续'
    })
  },

  onSocketFailure(session, message, code) {
    if (this.session !== session || !this.checkOwner()) return
    if (code === 4401) {
      getApp().expireUserSession(this.owner.token)
      this.checkOwner()
      return
    }
    // 握手被拒时微信可能只返回通用错误。用现有资料接口核对，仅 HTTP 401 可清理登录。
    if (this.data.starting || code === 1008) void getApp().loadUserProfile()
    this.finishTraining(message || '实时反馈连接已断开')
  },

  endTrial(view) {
    this.cleanup()
    this.savedSummary = null
    this.setData({
      ...emptyResult(), trialDone: true, training: false, starting: false, liveConnected: false, ...view
    })
  },

  finishTraining(status, final) {
    const session = this.session
    if (!session || !this.checkOwner()) return
    if (session.trial) {
      return this.endTrial({
        liveStatus: status, trialCount: session.trialCount,
        feedback: this.data.captureLost || this.data.slowSampling ? this.data.feedback : cycleCue(this.data.exerciseType)
      })
    }
    const plank = this.data.exerciseType === 'plank'
    if (session.supportsFinish) {
      // 仅按匹配末帧的正式回包结算，断线、隐藏、超时均不能回退到预览分数。
      session.summary = null
      if (final && final.summary) updateSummary(session, final, plank)
    }
    const summary = session.summary
    const confirmed = final && final.result_quality && final.result_quality.status === 'trusted' &&
      typeof final.score_receipt === 'string' && final.score_receipt && summary
    const issue = session.supportsFinish
      ? qualityIssue(final && final.result_quality, !confirmed) : qualityIssue(session.quality)
    const qualityDetails = qualityFacts(final ? final.result_quality : session.quality, session)
    this.cleanup()
    if (!summary || issue) {
      this.savedSummary = null
      const cue = retryCue(this.data.exerciseType, final ? final.result_quality : session.quality)
      this.setData({
        ...emptyResult(), starting: false, training: false, liveConnected: false, liveStatus: status,
        qualityWarning: issue, qualityDetails,
        feedback: issue ? (cue ? issue + '。' + cue + '请调整后重录。' : retryAdvice(issue))
          : plank ? '有效支撑不足 1 秒，本次没有可保存的成绩' : '尚未完成一次完整动作，本次没有可保存的成绩'
      })
      return
    }
    const { score, count, duration, feedback } = summary
    this.savedSummary = {
      exercise_type: this.data.exerciseType, score, count, duration, feedback, client_record_key: session.id,
      ...(confirmed ? { score_receipt: final.score_receipt } : {})
    }
    this.setData({
      starting: false, training: false, finishing: false, liveConnected: false, hasResult: true, showPoseScore: false,
      visibility: '', angle: '', sampleRate: null, slowSampling: false, captureLost: false, formReview: '',
      liveStatus: status, currentScore: score, count, holdTime: plank ? count : 0, duration, feedback,
      qualityWarning: '', qualityDetails,
      stage: '--', scoreItems: summary.scoreItems
    })
  },

  async saveTraining() {
    if (!this.savedSummary || this.data.saving || this.data.recordSaved) return
    if (!this.checkOwner()) return
    const record = this.savedSummary
    this.setData({ saving: true })
    try {
      const result = await saveExerciseRecord(record)
      if (record !== this.savedSummary || !this.checkOwner()) return
      if (result && result.record_saved === false) {
        this.savedSummary = null
        const issue = qualityIssue(result.result_quality, true)
        this.setData({
          ...emptyResult(), saving: false, qualityWarning: issue,
          qualityDetails: this.data.qualityDetails, feedback: retryAdvice(issue)
        })
        return
      }
      if (!result || !result.success) throw new Error((result && result.message) || '保存失败，请重试')
      trackTraining(this, 'training_saved', this.owner.userId)
      this.setData({ recordSaved: true })
      wx.showToast({ title: '已保存到运动记录', icon: 'success' })
    } catch (error) {
      if (record !== this.savedSummary || !this.checkOwner()) return
      wx.showToast({ title: error.message || '保存失败，请重试', icon: 'none' })
    } finally {
      if (record === this.savedSummary) this.setData({ saving: false })
    }
  },

  onCameraError() {
    if (this.data.finishing || !this.data.cameraEnabled || !auth.isTokenCurrent(this.viewerToken)) return
    setConsent('camera', false)
    const message = '相机无法启动，请检查权限或在手机上使用'
    if (this.session) this.finishTraining(message)
    else this.setData({ liveStatus: message })
    this.setData({ cameraEnabled: false, cameraUnavailable: true })
  },

  cleanup() {
    const session = this.session
    if (!session) return
    this.session = null
    if (!session.trial && session.hasFrame && this.owner && auth.isTokenCurrent(this.owner.token)) {
      trackTraining(this, 'training_end', this.owner.userId)
    }
    clearTimeout(session.timer)
    clearTimeout(session.trialTimer)
    clearReviewTimer(session)
    stopFrames(session)
    try { if (session.socket) session.socket.close({ code: 1000 }) } catch (error) {}
  }
})
