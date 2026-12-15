const { saveExerciseRecord } = require('../../services/records.js')
const { openExerciseSocket } = require('../../utils/websocket.js')
const { exerciseLabelMap, scoreLabelMap, scoreOrder } = require('../../utils/exercises.js')

const FRAME_INTERVAL_MS = 300
const RESPONSE_TIMEOUT_MS = 10000
const STAGES = { up: '上升', down: '下降', ready: '准备', open: '展开', closed: '收拢' }

function scoreClass(score) {
  if (score >= 90) return 'score-excellent'
  if (score >= 75) return 'score-good'
  if (score >= 60) return 'score-fair'
  return 'score-poor'
}

Page({
  data: {
    exerciseType: 'squat',
    cameraPosition: 'back',
    cameraEnabled: false,
    starting: false,
    training: false,
    saving: false,
    hasResult: false,
    recordSaved: false,
    currentScore: '--',
    count: 0,
    holdTime: 0,
    stage: '--',
    duration: 0,
    feedback: '准备开始训练',
    liveConnected: false,
    liveStatus: '实时反馈未连接',
    scoreItems: []
  },

  onLoad(options = {}) {
    const exerciseType = options.exerciseType || 'squat'
    if (exerciseLabelMap[exerciseType]) this.setData({ exerciseType })
  },

  onShow() {
    this.setData({ cameraEnabled: true })
  },

  onHide() {
    if (this.session) this.finishTraining('训练已暂停')
    this.setData({ cameraEnabled: false })
  },

  onUnload() {
    this.cleanup()
  },

  switchCamera() {
    if (this.data.training || this.data.starting || this.data.saving) return
    this.setData({ cameraPosition: this.data.cameraPosition === 'back' ? 'front' : 'back' })
  },

  toggleAnalysis() {
    if (this.data.starting || this.data.saving) return
    if (this.data.training) this.finishTraining('训练已结束')
    else this.startTraining()
  },

  async startTraining() {
    const app = getApp()
    if (!app.isLoggedIn()) {
      wx.navigateTo({ url: '/pages/login/login' })
      return
    }

    const session = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      userId: app.globalData.userId,
      scoreTotal: 0,
      poseFrames: 0,
      lastSentAt: 0,
      startedAt: 0,
      lastPoseAt: 0
    }
    this.session = session
    this.savedSummary = null
    this.setData({
      starting: true, hasResult: false, recordSaved: false, currentScore: '--', count: 0, holdTime: 0,
      duration: 0, stage: '--', scoreItems: [], liveStatus: '正在连接实时反馈', feedback: '请让全身进入画面'
    })

    try {
      await new Promise((resolve, reject) => wx.authorize({ scope: 'scope.camera', success: resolve, fail: reject }))
    } catch (error) {
      if (this.session === session) this.finishTraining('需授权相机后才能开始训练')
      return
    }
    if (this.session !== session) return
    try {
      session.timer = setTimeout(() => this.onSocketFailure(session), RESPONSE_TIMEOUT_MS)
      session.socket = openExerciseSocket(this.data.exerciseType, session.id, {
        open: () => this.onSocketOpen(session),
        message: (message) => this.onSocketMessage(session, message),
        close: () => this.onSocketFailure(session),
        error: () => this.onSocketFailure(session)
      })
    } catch (error) {
      this.finishTraining(error.message || '实时反馈连接失败')
    }
  },

  onSocketOpen(session) {
    if (this.session !== session) return
    clearTimeout(session.timer)
    const camera = wx.createCameraContext()
    if (!camera || typeof camera.onCameraFrame !== 'function' || typeof wx.arrayBufferToBase64 !== 'function') {
      this.finishTraining('当前设备无法读取实时相机画面，请使用微信真机或上传视频')
      return
    }
    session.startedAt = Date.now()
    this.setData({ starting: false, training: true, liveConnected: true, liveStatus: '等待相机画面' })
    try {
      session.frames = camera.onCameraFrame((frame) => this.sendFrame(session, frame))
      session.timer = setTimeout(() => this.onSocketFailure(session, '相机未返回画面，请在手机上重试'), RESPONSE_TIMEOUT_MS)
      session.frames.start({ fail: () => this.onSocketFailure(session, '无法读取相机画面，请检查权限') })
    } catch (error) {
      this.onSocketFailure(session, '无法读取相机画面，请检查权限')
    }
  },

  sendFrame(session, frame) {
    if (this.session !== session || session.awaitingFrame) return
    const now = Date.now()
    if (now - session.lastSentAt < FRAME_INTERVAL_MS) return
    session.lastSentAt = now
    const elapsed = Math.floor((now - session.startedAt) / 1000)
    if (elapsed !== this.data.duration) this.setData({ duration: elapsed })

    try {
      const { data, width, height } = frame
      const message = { type: 'frame', encoding: 'rgba', width, height, data: wx.arrayBufferToBase64(data), preview: false }
      clearTimeout(session.timer)
      session.awaitingFrame = true
      session.timer = setTimeout(() => this.onSocketFailure(session, '实时反馈超时，请重试'), RESPONSE_TIMEOUT_MS)
      session.socket.send({ data: JSON.stringify(message), fail: () => this.onSocketFailure(session) })
    } catch (error) {
      this.onSocketFailure(session, '无法读取相机画面')
    }
  },

  onSocketMessage(session, message) {
    if (this.session !== session || !message) return
    if (message.type === 'error') {
      this.onSocketFailure(session, message.message)
      return
    }
    if (message.type !== 'analysis_result') return
    clearTimeout(session.timer)
    session.awaitingFrame = false
    if (!message.pose_detected) {
      this.setData({ liveStatus: '未识别到完整人体', feedback: '请让全身进入画面，并保持光线充足' })
      return
    }

    const score = Number(message.score || 0)
    session.scoreTotal += score
    session.poseFrames += 1
    session.lastPoseAt = session.lastSentAt
    const feedback = String(message.feedback || '请继续').trim()
    const detailed = message.detailed_scores || {}
    const scoreItems = scoreOrder.filter((key) => Number.isFinite(Number(detailed[key]))).map((key) => {
      const value = Math.round(Number(detailed[key]))
      return { name: scoreLabelMap[key] || key, score: value, levelClass: scoreClass(value) }
    })
    session.lastFeedback = feedback
    this.setData({
      currentScore: Math.round(score), count: Number(message.count || 0),
      holdTime: Math.round(Number(message.hold_time || 0)),
      stage: STAGES[message.stage] || '--', liveStatus: '实时反馈已连接', feedback, scoreItems
    })
  },

  onSocketFailure(session, message) {
    if (this.session === session) this.finishTraining(message || '实时反馈连接已断开')
  },

  finishTraining(status) {
    const session = this.session
    const hasResult = Boolean(session && session.poseFrames)
    const feedback = hasResult ? session.lastFeedback : '本次未获得可保存的训练结果'
    const score = hasResult ? Math.round(session.scoreTotal / session.poseFrames) : '--'
    const duration = hasResult ? Math.max(1, Math.round((session.lastPoseAt - session.startedAt) / 1000)) : 0
    this.savedSummary = hasResult ? {
      exercise_type: this.data.exerciseType, score, count: this.data.count, duration,
      feedback, client_record_key: session.id
    } : null
    this.summaryUserId = hasResult ? session.userId : null
    this.cleanup()
    this.setData({
      starting: false, training: false, liveConnected: false, hasResult,
      liveStatus: status, currentScore: score, duration, feedback
    })
  },

  async saveTraining() {
    if (!this.savedSummary || this.data.saving || this.data.recordSaved) return
    if (!getApp().isLoggedIn() || getApp().globalData.userId !== this.summaryUserId) {
      wx.showToast({ title: '请使用开始训练的账号登录', icon: 'none' })
      return
    }
    this.setData({ saving: true })
    try {
      await saveExerciseRecord(this.savedSummary)
      this.setData({ recordSaved: true })
      wx.showToast({ title: '已保存到运动记录', icon: 'success' })
    } catch (error) {
      wx.showToast({ title: error.message || '保存失败，请重试', icon: 'none' })
    } finally {
      this.setData({ saving: false })
    }
  },

  onCameraError() {
    const message = '相机无法启动，请检查权限或在手机上使用'
    if (this.session) this.finishTraining(message)
    else this.setData({ liveStatus: message })
  },

  cleanup() {
    const session = this.session
    if (!session) return
    this.session = null
    clearTimeout(session.timer)
    if (session.frames) session.frames.stop()
    if (session.socket) session.socket.close({ code: 1000 })
  }
})
