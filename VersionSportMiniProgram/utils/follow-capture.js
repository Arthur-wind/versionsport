const { hasConsent, setConsent } = require('./privacy.js')
const { openFollowCamera } = require('./follow-camera.js')
const { exerciseGuideMap } = require('./exercises.js')
const { samplingView, visibilityLabel, liveFormReview, clearReviewTimer, STALE_FRAME_MS } = require('./capture-view.js')

const emptyCapture = {
  ai: false, cameraOn: false, position: 'front', authorizing: false, waiting: false,
  captureHint: '', captureLabel: '', captureProblem: '', framing: '', stable: false, visibility: '', formReview: '',
  groupCount: 0, groupScore: '—', draining: false, results: [], courseScore: '—',
  scoredGroups: 0, receiptError: false, aiUsed: false, sampleRate: null, slowSampling: false
}

// A segment is one uninterrupted connection. Each reply supersedes that
// segment's previous cumulative summary. No pixels are retained in the draft.
function summarize(routine, segments) {
  const rows = routine.movements.map(() => ({ units: 0, weighted: 0, groups: new Set() }))
  for (const s of segments) {
    const g = routine.groups[s.index]
    const row = rows[g.movement - 1]
    const weight = g.id === 'plank' ? s.seconds : s.count
    row.groups.add(s.index)
    row.units += weight
    row.weighted += weight * s.score
  }
  return rows.map(row => ({
    score: row.units ? Math.round(row.weighted / row.units * 100) / 100 : null,
    count: Math.floor(row.units + 1e-8), scored_groups: row.groups.size
  }))
}

function resultView(routine, segments, verified) {
  const rows = verified ? verified.items : summarize(routine, segments)
  const scores = rows.filter(row => row.score != null)
  const average = scores.length ? scores.reduce((n, row) => n + row.score, 0) / scores.length : null
  const course = verified ? verified.score : average
  return {
    courseScore: course == null ? '—' : course.toFixed(1),
    scoredGroups: verified ? verified.scored_groups : rows.reduce((sum, row) => sum + row.scored_groups, 0),
    results: rows.map((row, index) => {
      if (row.score == null) return '未捕捉到完整动作'
      return row.count + (routine.movements[index].id === 'plank' ? ' 秒有效支撑' : ' 次') +
        ' · ' + row.score.toFixed(1) + ' 分'
    })
  }
}

function requestCamera() {
  return new Promise(resolve => wx.authorize({
    scope: 'scope.camera', success: () => resolve(true), fail: () => resolve(false)
  }))
}

const captureMethods = {
  chooseLens() {
    if (this.data.authorizing || this.data.cameraOn) return
    this.setData({ position: this.data.position === 'front' ? 'back' : 'front' })
  },

  async enableAI() {
    if (!this.current() || !this.visible || this.data.phase !== 'ready' || this.data.authorizing || this.confirming) return
    this.setData({ authorizing: true, captureProblem: '' })
    const attempt = this.permission = {}
    const valid = () => this.permission === attempt && this.current() && this.visible
    try {
      if (!hasConsent('camera')) {
        const ok = await new Promise(resolve => wx.showModal({
          title: '启用 AI 连续跟练？',
          content: '准备和训练时，抽样画面会发送到 VersionSport 服务器做姿势识别、计数和评分，不保存视频。休息、暂停和离开时停止传输。确认打卡后才保存成绩，可在「隐私与数据」关闭相机授权。',
          confirmText: '同意开启', confirmColor: '#175744', cancelText: '取消',
          success: r => resolve(r.confirm), fail: () => resolve(false)
        }))
        if (!ok || !valid()) return
      }
      const allowed = await requestCamera()
      if (!valid()) return
      if (!allowed || (!hasConsent('camera') && !setConsent('camera', true))) {
        if (!allowed) setConsent('camera', false)
        this.setData({ captureProblem: '未开启相机，可检查微信权限或选择计时跟练。' })
        return
      }
      this.beginTraining(true)
    } catch (error) {
      if (valid()) this.setData({ captureProblem: '当前设备无法使用相机，仍可选择计时跟练。' })
    } finally {
      if (valid()) this.setData({ authorizing: false })
    }
  },

  mountCamera() {
    const group = this.routine.groups[this.state.index]
    if (!hasConsent('camera')) return this.captureFailed('实时相机授权已关闭，可改用计时跟练。')
    const attempt = this.cameraAttempt = { index: this.state.index, group, started: Date.now() }
    attempt.initTimer = setTimeout(() => {
      if (attempt === this.cameraAttempt) this.captureFailed('相机启动超时，请检查权限后重试。')
    }, 8000)
    this.setData({
      cameraOn: true, waiting: true, captureProblem: '', stable: false, sampleRate: null, slowSampling: false, visibility: '',
      captureLabel: '正在定位', captureHint: '请保持起始姿势', formReview: '', framing: exerciseGuideMap[group.id].subtitle,
      ...this.groupResult(attempt.index)
    })
  },

  cameraReady() {
    const a = this.cameraAttempt
    if (!a || !this.visible || !this.current() || a.device || a.closing) return
    clearTimeout(a.initTimer)
    const device = openFollowCamera({
      exerciseType: a.group.id, planId: this.id, groupIndex: a.index, token: this.token,
      onResult: (message, latency) => {
        if (this.cameraAttempt === a && this.current() && this.visible) this.cameraResult(a, message, latency)
      },
      onError: message => { if (this.cameraAttempt === a) this.captureFailed(message) }
    })
    if (this.cameraAttempt === a) a.device = device
    else device.close()
  },

  cameraError() {
    if (this.cameraAttempt && !this.cameraAttempt.closing) this.captureFailed('相机不可用，请检查微信权限或切换镜头。')
  },

  groupResult(index) {
    let total = 0, weighted = 0
    for (const item of this.segments) {
      if (item.index !== index) continue
      const units = this.routine.groups[index].id === 'plank' ? item.seconds : item.count
      total += units
      weighted += item.score * units
    }
    return { groupCount: Math.floor(total + 1e-8), groupScore: total ? (weighted / total).toFixed(1) : '—' }
  },

  cameraResult(a, m, latency) {
    const now = Date.now()
    if (!a.closing && !!m.work === !!a.working) {
      const visibility = visibilityLabel(m.capture_quality)
      const rate = samplingView(a, m.capture_ms, a.group.id)
      if (visibility !== this.data.visibility || rate.sampleRate != null) this.setData({ visibility, ...rate })
    }
    if (!m.work) {
      if (a.working || a.closing) return
      a.readyAt = m.stable ? now : null
      const hint = m.stable ? '已就位，保持姿势' : m.capture_hint || '请保持起始姿势'
      if (hint !== this.data.captureHint || !!m.stable !== this.data.stable) {
        this.setData({ stable: !!m.stable, captureHint: hint, captureLabel: m.stable ? '已就位' : '正在定位' })
      }
      return this.armCamera()
    }
    if (!a.working) return
    const summary = m.summary
    if (m.receipt && summary && summary.final_count > 0 && Number.isFinite(summary.avg_score) &&
        Number.isFinite(summary.duration_seconds) && summary.duration_seconds > 0) {
      if (!a.segment) {
        a.segment = { index: a.index }
        this.segments.push(a.segment)
      }
      Object.assign(a.segment, {
        receipt: m.receipt, count: summary.final_count, seconds: summary.duration_seconds, score: summary.avg_score
      })
    }
    if (a.closing) return
    const lost = !m.pose_detected || ['missing', 'unstable'].includes(m.capture_status)
    if (!lost) a.trackedAt = now
    const captureLabel = lost ? '调整站位' : m.capture_status === 'adjust' ? '调整姿势' : '正在识别'
    const captureHint = lost ? m.capture_hint || '请回到画面内' : m.feedback || m.capture_hint || a.group.focus
    const formReview = liveFormReview(this, a, m, latency)
    const result = this.groupResult(a.index)
    if (captureLabel !== this.data.captureLabel || captureHint !== this.data.captureHint || formReview !== this.data.formReview ||
        this.data.groupCount !== result.groupCount || this.data.groupScore !== result.groupScore) {
      this.setData({ ...result, captureLabel, captureHint, formReview, stable: !lost })
    }
  },

  armCamera() {
    const a = this.cameraAttempt
    if (!a || a.closing || a.working || !a.device || a.readyAt == null ||
        this.state.phase !== 'work' || this.state.tickAt == null || Date.now() - a.readyAt > 450) return
    a.working = true
    a.trackedAt = this.state.tickAt = Date.now()
    this.setData({ waiting: false, captureLabel: '正在识别', captureHint: a.group.focus })
    a.device.startWork()
  },

  // Start each new set only after a stable, recent starting pose. Do not
  // deduct mounting time from the work clock or infer repetitions while lost.
  waitingForCamera(now) {
    const a = this.cameraAttempt
    if (!this.data.ai || !a || a.closing || this.state.phase !== 'work') return false
    if (!a.working) {
      if (now - a.started > 30000) this.captureFailed('定位时间较长，请调整站位或改用计时跟练。')
      return true
    }
    if (now - a.trackedAt > STALE_FRAME_MS) {
      this.captureFailed('未能持续看清动作，已暂停。' +
        (this.data.stable ? '请检查相机或网络后继续。' : this.data.captureHint || '请调整位置后继续。'))
      return true
    }
    return false
  },

  captureFailed(message) {
    if (!this.current()) return this.clearView()
    this.transition('pause')
    this.closeCamera()
    this.setData({ captureProblem: message })
  },

  closeCamera(drain = false) {
    const a = this.cameraAttempt
    if (!a) return
    clearTimeout(a.initTimer)
    clearReviewTimer(a)
    if (drain && a.device && a.working && this.visible && this.current()) {
      a.closing = true
      this.setData({ cameraOn: false, draining: true, waiting: false, formReview: '' })
      a.device.finish().then(() => {
        if (this.cameraAttempt !== a) return
        this.closeCamera()
      })
      return
    }
    this.cameraAttempt = null
    if (a.device) a.device.close()
    if (this.unloaded) return
    const review = this.state && this.state.phase === 'review' && this.current()
    this.setData({ cameraOn: false, draining: false, waiting: false, formReview: '',
      ...(review ? resultView(this.routine, this.segments) : {}) })
  },

  useTimer() {
    if (!this.data.paused || this.data.draining || !this.current()) return
    this.setData({ ai: false, captureProblem: '' })
    this.resume()
  }
}

module.exports = { emptyCapture, captureMethods, resultView }
