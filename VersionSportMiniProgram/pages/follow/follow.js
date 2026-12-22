const { getTrainingPlanHome, finishFollow } = require('../../services/training.js')
const session = require('../../core/session.js')
const { buildRoutine, clock, initialState, advance, timerView } = require('../../utils/follow.js')
const { emptyCapture, captureMethods, resultView } = require('../../utils/follow-capture.js')
const { canCalibrate } = require('../../utils/motion-calibration.js')

// 进度仅随本次小程序会话保留。重新打开时仍需向服务端核对计划归属、状态和组序列。
function draftsFor(token, userId) {
  const app = getApp()
  const drafts = app.followDrafts
  if (!drafts || drafts.token !== token || drafts.userId !== userId) {
    app.followDrafts = { token, userId, plans: {} }
  }
  return app.followDrafts.plans
}

Page({
  ...captureMethods,
  manualUsageActions: ['openTrial'],
  data: {
    ...emptyCapture,
    loading: false, error: '', title: '', movements: [], trialOptions: [], count: 0,
    plannedTime: '', totalTime: '', hasMatches: false, phase: 'ready',
    saving: false, saveError: '', saved: false, replayed: false, earned: 0
  },

  onLoad(options) {
    this.id = Number(options.id)
    this.token = session.getToken()
    this.userId = session.getUserId()
    this.visible = true
    return this.loadPlan()
  },

  current() {
    return !this.unloaded && session.isTokenCurrent(this.token) && this.userId === session.getUserId()
  },

  async loadPlan() {
    if (this.data.loading) return
    if (!this.current()) return this.setData({ error: '请先登录，再从我的计划进入。' })
    if (!Number.isSafeInteger(this.id) || this.id <= 0) return this.setData({ error: '请选择有效的训练计划。' })
    this.setData({ loading: true, error: '' })
    try {
      const response = await getTrainingPlanHome(this.userId)
      if (!this.current()) return
      if (!response || response.success === false || !Array.isArray(response.plans)) {
        throw new Error('未能读取训练计划，请重试。')
      }
      const plan = response.plans.find(item => item.id === this.id && item.user_id === this.userId)
      this.drafts = draftsFor(this.token, this.userId)
      if (!plan || plan.status !== 'pending') {
        delete this.drafts[this.id]
        throw new Error(plan ? '该计划已结束，请返回查看。' : '未找到可跟练的计划。')
      }
      if (plan.source_type === 'vip_slim' && response.role !== 'vip') {
        delete this.drafts[this.id]
        throw new Error('个性化减脂计划仅对 VIP 会员开放。')
      }
      const routine = this.routine = buildRoutine(plan.items)
      const draft = this.drafts[this.id]
      const restored = draft && draft.signature === routine.signature ? draft : null
      this.state = restored ? restored.state : initialState()
      this.segments = restored && restored.segments || []
      if (this.state.phase === 'ready') delete this.drafts[this.id]
      this.setData({
        ...emptyCapture, ...(restored && restored.mode || {}),
        ...(this.state.phase === 'review' && restored && restored.mode && restored.mode.aiUsed
          ? resultView(routine, this.segments) : {}),
        title: plan.title, movements: routine.movements, count: routine.groups.length,
        trialOptions: routine.movements.filter((item, i, all) =>
          canCalibrate(item.id) && all.findIndex(other => other.id === item.id) === i),
        plannedTime: clock(routine.active), totalTime: clock(routine.total),
        hasMatches: !!(plan.matching_records && plan.matching_records.length),
        ...timerView(routine, this.state)
      })
    } catch (error) {
      if (this.current()) this.setData({ error: error.message || '加载失败，请重试。' })
    } finally {
      if (this.current()) this.setData({ loading: false })
    }
  },

  onShow() {
    this.visible = true
    if (!this.current()) this.clearView()
  },
  onHide() {
    this.visible = false
    this.permission = null
    if (this.data.authorizing) this.setData({ authorizing: false })
    this.transition('pause')
    this.closeCamera()
    this.stopTimer()
  },
  onUnload() {
    this.onHide()
    this.unloaded = true
  },
  clearView() {
    this.stopTimer()
    this.state = null
    this.segments = []
    this.closeCamera()
    this.setData({ ...emptyCapture, loading: false, error: '登录状态已变更，请重新进入。', title: '', movements: [], trialOptions: [], current: null })
  },
  stopTimer() {
    if (this.interval == null) return
    clearInterval(this.interval)
    this.interval = null
    if (wx.setKeepScreenOn) wx.setKeepScreenOn({ keepScreenOn: false })
  },
  transition(action) {
    if (!this.state || this.unloaded || (!this.visible && action !== 'pause')) return
    if (!this.current()) return this.clearView()
    const previous = this.state
    const now = Date.now()
    if (action === 'tick' && this.waitingForCamera(now)) return
    if (action === 'pause' && previous.tickAt != null && this.data.waiting && previous.phase === 'work') {
      previous.tickAt = now
    }
    const next = advance(this.routine, previous, action, now)
    if (next === previous) return
    this.state = next
    if (next.tickAt === null) {
      this.stopTimer()
      const { ai, aiUsed, position, qualityNotes } = this.data
      this.drafts[this.id] = { signature: this.routine.signature, state: next,
        mode: { ai, aiUsed, position, qualityNotes }, segments: this.segments }
    } else if (this.interval == null) {
      if (wx.setKeepScreenOn) wx.setKeepScreenOn({ keepScreenOn: true })
      this.interval = setInterval(() => this.transition('tick'), 200)
    }
    if (previous.phase !== next.phase && action === 'tick' && wx.vibrateShort) {
      wx.vibrateShort({ type: 'light' })
    }
    if (previous.phase !== next.phase || next.tickAt === null || previous.tickAt === null ||
        Math.ceil(previous.remaining / 1000) !== Math.ceil(next.remaining / 1000)) {
      this.setData(timerView(this.routine, next))
    }
    if (this.data.ai) {
      if (next.phase === 'rest' || next.phase === 'review') {
        if (previous.phase === 'work') this.closeCamera(true)
      } else if (next.tickAt == null) this.closeCamera(previous.phase === 'work' && this.visible)
      else if (!this.cameraAttempt) this.mountCamera()
      else if (previous.phase !== next.phase) this.armCamera()
    }
    if (next.phase === 'review' && this.data.aiUsed && !this.data.draining) {
      this.setData(resultView(this.routine, this.segments))
    }
  },

  openTrial(event) {
    if (!this.current() || !this.visible || this.data.phase !== 'ready' || this.data.authorizing ||
        this.data.loading || this.data.error || this.confirming) return
    const id = event.currentTarget.dataset.id
    if (!this.data.trialOptions.some(item => item.id === id)) return
    wx.navigateTo({
      url: '/pages/realtime/realtime?trialOnly=1&exerciseType=' + id + '&lens=' + this.data.position
    })
  },

  start() {
    if (!this.data.authorizing) this.beginTraining(false)
  },
  beginTraining(ai) {
    if (!this.current() || this.data.phase !== 'ready' || this.confirming) return
    const begin = () => {
      this.setData({ ai, aiUsed: ai, captureProblem: '' })
      this.transition('start')
      if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    }
    if (!this.data.hasMatches) return begin()
    this.confirming = true
    wx.showModal({
      title: '今天已有相同动作的记录',
      content: '跟练会另计一场。若已练完，请返回我的计划，选择「完成打卡」关联已有记录。',
      confirmText: '再练一场', cancelText: '先不练', confirmColor: '#175744',
      success: res => { if (res.confirm && this.visible && this.current()) begin() },
      complete: () => { this.confirming = false }
    })
  },
  pause() { this.transition('pause') },
  resume() { if (!this.data.draining) this.transition('resume') },
  skipRest() { if (!this.data.draining) this.transition('skipRest') },
  reset() {
    if (!this.current() || !this.data.paused) return
    wx.showModal({
      title: '重新开始跟练？', content: '将清除本次跟练进度，不会打卡或新增记录。',
      confirmText: '重新开始', confirmColor: '#ad3817',
      success: res => {
        if (!res.confirm || !this.visible || !this.current() || !this.data.paused) return
        delete this.drafts[this.id]
        this.closeCamera()
        this.segments = []
        this.state = initialState()
        this.setData({ ...emptyCapture, ...timerView(this.routine, this.state) })
      }
    })
  },

  submitTimeOnly() {
    if ((!this.data.receiptError && !this.data.qualityNotes.length) || this.data.saving || this.data.draining) return
    wx.showModal({
      title: '仅保存计时？', content: '本次训练将保留时长，不保存识别次数和评分。',
      confirmText: '仅存计时', confirmColor: '#175744',
      success: r => { if (r.confirm) this.submit(true) }
    })
  },
  async submit(onlyTime) {
    if (!this.current() || !this.visible || !this.state || this.state.phase !== 'review' ||
        this.data.saved || this.data.saving || this.data.error || this.data.draining) return
    this.setData({ saving: true, saveError: '' })
    try {
      const receipts = this.data.aiUsed && onlyTime !== true ? this.segments.map(s => s.receipt) : undefined
      const result = await finishFollow(this.id, this.routine.groups.map(group => group.seconds), receipts)
      if (!this.current()) return
      if (!result || !result.success || !['saved', 'replayed'].includes(result.follow_status)) {
        throw new Error((result && result.message) || '未确认打卡结果，请重试。')
      }
      delete this.drafts[this.id]
      const replayed = result.follow_status === 'replayed'
      this.setData({ saved: true, earned: result.earned_coins || 0, replayed, receiptError: false,
        aiUsed: !replayed && !!result.analysis,
        ...(result.analysis ? resultView(this.routine, this.segments, result.analysis) : {}) })
      this.segments = []
      if (getApp().loadUserProfile) getApp().loadUserProfile()
    } catch (error) {
      if (!this.current()) return
      if (error.statusCode === 409 || error.statusCode === 403) {
        delete this.drafts[this.id]
        this.state = null
        this.setData({ error: error.message || '计划状态已变更，请返回查看。', title: '', movements: [] })
      } else {
        this.setData({ receiptError: this.data.aiUsed && error.statusCode === 422,
          saveError: error.message || '未确认打卡结果，请重试。' })
      }
    } finally {
      if (this.current()) this.setData({ saving: false })
    }
  },
  back() {
    if (getCurrentPages().length > 1) wx.navigateBack({ delta: 1 })
    else wx.reLaunch({ url: '/pages/index/index' })
  }
})
