// 仅用于控制传输。计分、判断完整性和生成质量结论均由服务端负责。
const SETTLE_MS = 1200
const frameInterval = exercise => exercise === 'jumping_jack' ? 65 : 85

function adaptStream(stream, latency) {
  stream.slow = latency > 250 ? stream.slow + 1 : 0
  stream.fast = latency < 130 ? stream.fast + 1 : 0
  if (stream.slow >= 4) stream.maxSide = 320
  if (stream.fast >= 12) stream.maxSide = 384
}

const reasons = {
  no_complete_motion: '未识别到完整动作或有效支撑',
  low_fps: '有效帧率偏低',
  occlusion: '关键部位遮挡或出框',
  frequent_loss: '多次丢失动作轨迹',
  long_gap: '画面长时间中断',
  incomplete: '动作记录不完整',
  missing_clock: '缺少可靠的拍摄时间',
  truncated: '视频或采集中途结束'
}

// 旧版没有质量字段，按原协议展示。协商结算后，缺少最终确认一律不能保存。
function qualityIssue(quality, unconfirmed = false) {
  if (!quality || quality.status === 'trusted') return unconfirmed ? '未确认最终成绩' : ''
  const label = quality.status === 'review' ? '需复核' : '不可判'
  const codes = Array.isArray(quality.reasons) ? quality.reasons : []
  const details = codes.map(code => reasons[code]).filter(text => typeof text === 'string')
  return label + ' · ' + (details.join('、') || '未获得可靠的动作记录')
}

function retryAdvice(issue) {
  return issue + '。请让全身入镜，保持网络稳定后重录。'
}

// 仅供真机核对，不上传、不参与评分。每个连续工作段只留最近 200 个匹配回包的耗时。
function recordLatency(source, ms) {
  if (!Number.isFinite(ms) || ms < 0) return
  if (!source.latencies) source.latencies = []
  if (source.latencies.length === 200) source.latencies.shift()
  source.latencies.push(ms)
}

function qualityFacts(quality, source) {
  const values = []
  const obs = (quality && quality.observations) || {}
  if (Number.isFinite(obs.effective_fps)) values.push('有效 ' + obs.effective_fps + ' 帧/秒')
  if (Number.isFinite(obs.coverage)) values.push('可用帧 ' + (obs.coverage * 100).toFixed(1) + '%')
  if (Number.isInteger(obs.interruptions)) values.push('中断 ' + obs.interruptions + ' 次')
  if (source && source.latencies && source.latencies.length) {
    const times = source.latencies.slice().sort((a, b) => a - b)
    const quantile = p => times[Math.ceil(times.length * p) - 1]
    values.push('最近 ' + times.length + ' 帧延迟 p50/p95 为 ' + quantile(.5) + '/' + quantile(.95) + ' 毫秒')
  }
  return values.join(' · ')
}

// 只统计已获得分析结果的采样帧。相机预览帧率不能代表识别速度。
function samplingView(state, ms, exercise, quality) {
  if (!Number.isInteger(ms)) return {}
  if (state.sampleStart == null) {
    state.sampleStart = ms
    state.samples = 0
    return {}
  }
  state.samples++
  const span = ms - state.sampleStart
  if (span < 1200) return {}
  const rate = 1000 * state.samples / span
  state.sampleStart = ms
  state.samples = 0
  const target = quality && quality.observations && quality.observations.target_fps
  // 旧协议没有下发参考帧率时，仅保留原有网络提示。
  const fps = Number.isFinite(target) && target > 0 ? target : exercise === 'jumping_jack' ? 6 : 4
  return { sampleRate: Math.round(rate * 10) / 10, slowSampling: rate < fps }
}

function visibilityLabel(quality) {
  if (!quality || !Number.isInteger(quality.visible) || !Number.isInteger(quality.required) ||
      quality.required < 1 || quality.visible < 0 || quality.visible > quality.required) return ''
  const label = quality.basis === 'upper_body' ? '上肢计次 ' : '关键点 '
  return label + quality.visible + '/' + quality.required
}

function angleLabel(angles = {}) {
  if (!angles) return ''
  const labels = {
    left_knee: '左膝', right_knee: '右膝', left_elbow: '左肘', right_elbow: '右肘',
    body_angle: '身体夹角', arm_open: '手臂展开'
  }
  return Object.keys(labels).filter(key => Number.isFinite(angles[key]))
    .map(key => labels[key] + ' ' + Math.round(angles[key]) + '°').join(' · ')
}

const STALE_FRAME_MS = 1200

function formReviewText(review) {
  if (!review || review.model !== 'form-v1') return ''
  if (review.label === 'good') return '动作接近示范'
  if (review.label === 'bad') return '建议对照示范复核动作'
  return ''
}

function clearReviewTimer(source) {
  clearTimeout(source.reviewTimer)
  source.reviewTimer = null
}

// 辅助提示只属于当前连接。按采样时间过期，即使下一帧没有回传也清除。
function liveFormReview(page, source, message, latency) {
  clearReviewTimer(source)
  if (!message.pose_detected || qualityIssue(message.result_quality) || ['missing', 'unstable'].includes(message.capture_status) ||
      !(latency >= 0 && latency < STALE_FRAME_MS)) return ''
  const text = formReviewText(message.form_review)
  if (text) {
    const timer = setTimeout(() => {
      if (source.reviewTimer !== timer) return
      source.reviewTimer = null
      page.setData({ formReview: '' })
    }, STALE_FRAME_MS - latency)
    source.reviewTimer = timer
  }
  return text
}

module.exports = {
  SETTLE_MS, frameInterval, adaptStream, qualityIssue, retryAdvice, recordLatency, qualityFacts,
  samplingView, visibilityLabel, angleLabel, formReviewText, liveFormReview, clearReviewTimer, STALE_FRAME_MS
}
