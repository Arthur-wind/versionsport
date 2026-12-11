const API = require('../../utils/api.js')
const websocketManager = require('../../utils/websocket.js')
const { scoreLabelMap, scoreOrder } = require('../../utils/exercises.js')

Page({
  data: {
    text: {
      ready: '准备开始录像',
      analyzed: '反馈已生成',
      recording: '录像中，停止后生成反馈',
      processing: '已停止录像，正在生成反馈...',
      started: '开始录像',
      startFail: '启动录像失败',
      stopped: '录像已停止',
      liveConnecting: '实时反馈连接中...',
      liveConnected: '实时反馈已连接',
      liveUnavailable: '实时反馈暂不可用，停止后仍会生成汇总反馈',
      liveDisconnected: '实时反馈已断开',
      liveIdle: '未连接实时反馈',
      cameraPermission: '需要摄像头权限',
      recordPermission: '需要录音权限才能完成录像',
      permissionState: '无法获取授权状态',
      cameraError: '相机启动失败',
      analyzeError: '获取反馈失败',
      serverUnavailable: '服务没连上，检查网络后重试',
      guide: '请确保全身在画面中并完整完成动作',
      scoreLabel: '当前得分',
      countLabel: '完成次数',
      stageLabel: '当前阶段',
      durationLabel: '运动时长',
      feedbackLabel: '动作反馈',
      pointUnit: '分',
      switchCamera: '切换镜头',
      stop: '停止录像',
      start: '开始录像',
      processingAction: '生成中...',
      reset: '重置'
    },
    exerciseType: 'squat',
    cameraPosition: 'back',
    isRecording: false,
    isProcessing: false,
    currentScore: 0,
    count: 0,
    stage: '--',
    duration: 0,
    feedback: '准备开始录像',
    detailedScores: null,
    scoreItems: [],
    hasResult: false,
    liveConnected: false,
    liveStatus: '未连接实时反馈'
  },

  stageTransMap: {
    'up': '上升',
    'down': '下降',
    'ready': '准备',
    'open': '展开',
    'closed': '收拢'
  },

  translateStage(eng) {
    return this.stageTransMap[eng] || eng || '--'
  },

  onLoad(options) {
    this.setData({ exerciseType: options.exerciseType || 'squat' })
  },

  onReady() {
    this.cameraContext = wx.createCameraContext()
  },

  onUnload() {
    this.cleanup()
  },

  onHide() {
    if (this.data.isRecording) this.stopRecording(false)
  },

  getCurrentUserId() {
    const app = getApp()
    return app.isLoggedIn && app.isLoggedIn() ? Number(app.globalData.userId || 0) : 0
  },

  ensureLoginBeforeAnalysis() {
    if (this.getCurrentUserId() > 0) return true
    wx.showModal({
      title: '请先登录',
      content: '登录后才会把运动记录同步到你的个人账户，是否现在去登录？',
      confirmText: '去登录',
      success: (res) => {
        if (res.confirm) wx.navigateTo({ url: '/pages/login/login' })
      }
    })
    return false
  },

  getCameraContext() {
    if (!this.cameraContext) this.cameraContext = wx.createCameraContext()
    return this.cameraContext
  },

  getScoreLevelClass(score) {
    if (score >= 90) return 'score-excellent'
    if (score >= 75) return 'score-good'
    if (score >= 60) return 'score-fair'
    return 'score-poor'
  },

  buildScoreItems(detailedScores) {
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
    return items
  },

  getFinalStage(frames = []) {
    for (let index = frames.length - 1; index >= 0; index -= 1) {
      const stage = String((frames[index] && frames[index].stage) || '').trim()
      if (stage) return this.translateStage(stage)
    }
    return '--'
  },

  formatDuration(value) {
    const numeric = Number(value || 0)
    if (!Number.isFinite(numeric) || numeric <= 0) return 0
    return Number.isInteger(numeric) ? numeric : Number(numeric.toFixed(1))
  },

  switchCamera() {
    if (this.data.isRecording || this.data.isProcessing) return
    this.setData({ cameraPosition: this.data.cameraPosition === 'back' ? 'front' : 'back' })
  },

  async toggleAnalysis() {
    if (this.data.isProcessing) return
    if (this.data.isRecording) {
      await this.stopRecording(true)
      return
    }
    await this.startRecording()
  },

  async startRecording() {
    if (!this.ensureLoginBeforeAnalysis()) return

    try {
      await this.requestRecordingPermissions()
      await this.startCameraRecord()
      this.clearTimers()
      this.setData({
        isRecording: true,
        isProcessing: false,
        currentScore: 0,
        count: 0,
        stage: '--',
        duration: 0,
        feedback: this.data.text.recording,
        detailedScores: null,
        scoreItems: [],
        hasResult: false,
        liveConnected: false,
        liveStatus: this.data.text.liveConnecting
      })
      this.startLiveFeedback()
      this.durationTimer = setInterval(() => {
        this.setData({ duration: this.data.duration + 1 })
      }, 1000)
      this.recordTimeoutTimer = setTimeout(() => {
        if (this.data.isRecording) this.stopRecording(true)
      }, 30000)
      wx.showToast({ title: this.data.text.started, icon: 'success' })
    } catch (error) {
      this.clearTimers()
      this.setData({ isRecording: false, isProcessing: false, feedback: this.data.text.ready })
      wx.showToast({ title: error.message || this.data.text.startFail, icon: 'none' })
    }
  },

  startCameraRecord() {
    return new Promise((resolve, reject) => {
      const cameraContext = this.getCameraContext()
      cameraContext.startRecord({
        timeoutCallback: () => resolve(),
        success: () => resolve(),
        fail: (error) => reject(error || new Error(this.data.text.startFail))
      })
    })
  },

  stopCameraRecord() {
    return new Promise((resolve, reject) => {
      const cameraContext = this.getCameraContext()
      cameraContext.stopRecord({
        success: (res) => resolve(res || {}),
        fail: (error) => reject(error || new Error(this.data.text.analyzeError))
      })
    })
  },

  async stopRecording(shouldAnalyze = true) {
    if (this.stopPromise) return this.stopPromise
    if (!this.data.isRecording) return null

    this.stopPromise = this.doStopRecording(shouldAnalyze)
      .finally(() => {
        this.stopPromise = null
      })
    return this.stopPromise
  },

  async doStopRecording(shouldAnalyze) {
    this.clearTimers()
    this.setData({ isRecording: false })
    this.stopLiveFeedback()

    let recordResult = null
    try {
      recordResult = await this.stopCameraRecord()
    } catch (error) {
      this.setData({ feedback: this.data.text.stopped })
      wx.showToast({ title: error.message || this.data.text.analyzeError, icon: 'none' })
      return null
    }

    if (!shouldAnalyze) {
      this.setData({ feedback: this.data.text.stopped })
      return recordResult
    }

    const videoPath = String((recordResult && recordResult.tempVideoPath) || '').trim()
    if (!videoPath) {
      this.setData({ feedback: this.data.text.analyzeError })
      wx.showToast({ title: this.data.text.analyzeError, icon: 'none' })
      return null
    }

    const userId = this.getCurrentUserId()
    if (!userId) {
      this.setData({ feedback: this.data.text.ready })
      this.ensureLoginBeforeAnalysis()
      return null
    }

    this.setData({ isProcessing: true, feedback: this.data.text.processing })
    wx.showLoading({ title: '检测中...' })

    try {
      const isServerHealthy = await API.checkServerHealth()
      if (!isServerHealthy) {
        throw new Error(this.data.text.serverUnavailable)
      }

      const result = await API.analyzeVideo(videoPath, this.data.exerciseType, userId)
      if (!result.success) {
        throw new Error(result.error || result.message || this.data.text.analyzeError)
      }

      this.applyVideoResult(result)
      wx.showToast({ title: this.data.text.analyzed, icon: 'success' })
      return result
    } catch (error) {
      this.setData({
        feedback: error.message || this.data.text.analyzeError,
        stage: '--',
        currentScore: 0,
        count: 0,
        detailedScores: null,
        scoreItems: [],
        hasResult: false
      })
      wx.showToast({ title: error.message || this.data.text.analyzeError, icon: 'none' })
      return null
    } finally {
      wx.hideLoading()
      this.setData({ isProcessing: false })
    }
  },

  applyVideoResult(result) {
    const summary = result.summary || {}
    const detailedScores = (summary && summary.detailed_scores_avg) || {}
    const feedback = String(result.ai_feedback || summary.most_common_feedback || this.data.text.analyzed).trim()
    this.setData({
      currentScore: Math.round(Number(summary.avg_score || 0)),
      count: Number(summary.final_count || 0),
      stage: this.getFinalStage(result.frames || []),
      duration: this.formatDuration(summary.duration_seconds || this.data.duration),
      feedback: feedback || this.data.text.analyzed,
      detailedScores: Object.keys(detailedScores).length ? detailedScores : null,
      scoreItems: this.buildScoreItems(detailedScores),
      hasResult: true
    })
  },

  resetAnalysis() {
    if (this.data.isRecording || this.data.isProcessing) return
    this.clearTimers()
    this.stopLiveFeedback()
    this.setData({
      count: 0,
      stage: '--',
      duration: 0,
      currentScore: 0,
      feedback: this.data.text.ready,
      scoreItems: [],
      detailedScores: null,
      hasResult: false,
      liveConnected: false,
      liveStatus: this.data.text.liveIdle
    })
  },

  startLiveFeedback() {
    this.stopLiveFeedback()
    this.liveFrameCaptureBusy = false
    this.liveFrameErrorCount = 0

    websocketManager.on('analysis_result', (result) => this.applyLiveResult(result))
    websocketManager.on('error', (error) => this.handleLiveFeedbackError(error))
    websocketManager.on('pong', () => {})
    websocketManager.connect(
      this.data.exerciseType,
      () => {
        websocketManager.reset()
        this.setData({ liveConnected: true, liveStatus: this.data.text.liveConnected })
        this.startLiveFrameTimer()
      },
      () => {
        this.clearLiveFrameTimer()
        if (this.data.isRecording) {
          this.setData({ liveConnected: false, liveStatus: this.data.text.liveDisconnected })
        }
      },
      () => {
        this.clearLiveFrameTimer()
        if (this.data.isRecording) {
          this.setData({ liveConnected: false, liveStatus: this.data.text.liveUnavailable })
        }
      }
    )
  },

  startLiveFrameTimer() {
    this.clearLiveFrameTimer()
    this.liveFrameTimer = setInterval(() => {
      this.captureAndSendLiveFrame()
    }, 1500)
    this.captureAndSendLiveFrame()
  },

  clearLiveFrameTimer() {
    if (this.liveFrameTimer) {
      clearInterval(this.liveFrameTimer)
      this.liveFrameTimer = null
    }
  },

  captureAndSendLiveFrame() {
    if (!this.data.isRecording || !websocketManager.isConnected || this.liveFrameCaptureBusy) return

    this.liveFrameCaptureBusy = true
    this.getCameraContext().takePhoto({
      quality: 'low',
      success: (res) => {
        const tempImagePath = String((res && res.tempImagePath) || '').trim()
        if (!tempImagePath) return

        try {
          const imageBase64 = wx.getFileSystemManager().readFileSync(tempImagePath, 'base64')
          websocketManager.sendFrame(imageBase64)
        } catch (error) {
          this.handleLiveFeedbackError(error)
        }
      },
      fail: (error) => this.handleLiveFeedbackError(error),
      complete: () => {
        this.liveFrameCaptureBusy = false
      }
    })
  },

  applyLiveResult(result = {}) {
    if (!this.data.isRecording) return

    const detailedScores = result.detailed_scores || {}
    const hasDetailedScores = Object.keys(detailedScores).length > 0
    this.setData({
      currentScore: Math.round(Number(result.score || 0)),
      count: Number(result.count || result.hold_time || 0),
      stage: this.translateStage(String(result.stage || '--')) || '--',
      feedback: String(result.feedback || this.data.text.recording).trim() || this.data.text.recording,
      detailedScores: hasDetailedScores ? detailedScores : this.data.detailedScores,
      scoreItems: hasDetailedScores ? this.buildScoreItems(detailedScores) : this.data.scoreItems,
      liveConnected: true,
      liveStatus: this.data.text.liveConnected
    })
  },

  handleLiveFeedbackError(error) {
    if (!this.data.isRecording) return

    this.liveFrameErrorCount = (this.liveFrameErrorCount || 0) + 1
    if (this.liveFrameErrorCount >= 3) {
      this.clearLiveFrameTimer()
      this.setData({ liveConnected: false, liveStatus: this.data.text.liveUnavailable })
      return
    }

    if (error && error.message) {
      this.setData({ liveStatus: this.data.text.liveUnavailable })
    }
  },

  stopLiveFeedback() {
    this.clearLiveFrameTimer()
    this.liveFrameCaptureBusy = false
    this.liveFrameErrorCount = 0
    websocketManager.off('analysis_result')
    websocketManager.off('error')
    websocketManager.off('pong')
    websocketManager.close()
  },

  requestRecordingPermissions() {
    return new Promise((resolve, reject) => {
      wx.getSetting({
        success: (res) => {
          const missingScopes = []
          if (!res.authSetting['scope.camera']) missingScopes.push('scope.camera')
          if (!res.authSetting['scope.record']) missingScopes.push('scope.record')
          if (!missingScopes.length) {
            resolve()
            return
          }

          const authorizeNext = (index) => {
            if (index >= missingScopes.length) {
              resolve()
              return
            }
            const scope = missingScopes[index]
            wx.authorize({
              scope,
              success: () => authorizeNext(index + 1),
              fail: () => reject(new Error(scope === 'scope.record' ? this.data.text.recordPermission : this.data.text.cameraPermission))
            })
          }

          authorizeNext(0)
        },
        fail: () => reject(new Error(this.data.text.permissionState))
      })
    })
  },

  onCameraError() {
    wx.showToast({ title: this.data.text.cameraError, icon: 'none' })
  },

  clearTimers() {
    if (this.durationTimer) {
      clearInterval(this.durationTimer)
      this.durationTimer = null
    }
    if (this.recordTimeoutTimer) {
      clearTimeout(this.recordTimeoutTimer)
      this.recordTimeoutTimer = null
    }
  },

  cleanup() {
    this.clearTimers()
    this.stopLiveFeedback()
    this.cameraContext = null
  }
})
