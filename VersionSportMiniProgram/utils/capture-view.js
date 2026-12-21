// 只统计已获得分析结果的采样帧。相机预览帧率不能代表识别速度。
function samplingView(state, ms, exercise) {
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
  return { sampleRate: Math.round(rate * 10) / 10, slowSampling: rate < (exercise === 'jumping_jack' ? 6 : 4) }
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
  if (!message.pose_detected || ['missing', 'unstable'].includes(message.capture_status) ||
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
  samplingView, visibilityLabel, angleLabel, formReviewText, liveFormReview, clearReviewTimer, STALE_FRAME_MS
}
