const { STALE_FRAME_MS } = require('./capture-view.js')

const TRIAL_MS = 30000
const canCalibrate = id => id === 'squat' || id === 'pushup'

function cycleCue(id) {
  return id === 'pushup'
    ? '从撑起开始，下放再撑起，肩、肘、手腕全程入镜。'
    : '从站直开始，下蹲再站直，肩、髋、膝、脚踝全程入镜。'
}

function retryCue(id, quality) {
  if (!canCalibrate(id) || !quality || !Array.isArray(quality.reasons)) return ''
  const reasons = quality.reasons
  if (reasons.includes('frequent_loss') || reasons.includes('occlusion')) {
    return id === 'pushup'
      ? '请固定手机，从侧面拍摄，确认撑起和下放时手腕与脚踝都在画面内。'
      : '请固定手机，侧拍全身，站直和下蹲时都要看清肩、髋、膝和脚踝。'
  }
  if (reasons.includes('low_fps') || reasons.includes('long_gap')) {
    return '画面不连贯，请检查网络，移到信号稳定的位置。'
  }
  return reasons.includes('incomplete') || reasons.includes('no_complete_motion') ? cycleCue(id) : ''
}

function missingCue(id, quality) {
  if (quality.reason === 'no_person') return '请回到画面中央，面向光源，避开逆光。'
  if (!Array.isArray(quality.missing) || !quality.missing.length) return ''
  const parts = quality.missing.slice(0, 2).join('、')
  if (quality.reason === 'out_of_frame') {
    if (id === 'squat' && /脚踝|膝/.test(parts) && !/肩/.test(parts)) {
      return parts + '出框，请后移手机，镜头稍向下，脚下留出空隙。'
    }
    return parts + '出框，请后移手机，' + (id === 'pushup' ? '在身体两端留出空隙。' : '头顶和脚下都留出空隙。')
  }
  if (/肘|腕/.test(parts)) return parts + '被遮挡，请从斜侧面拍，让近侧手臂与躯干分开。'
  if (/髋|膝|踝/.test(parts)) return parts + '看不清，请移开遮挡，侧拍同一侧髋、膝和脚踝。'
  return parts + '看不清，请移开遮挡，稍微调整手机角度。'
}

// 给当前连接、当前阶段的画面提供建议。既不修改服务端阈值，也不把提示当作计次依据。
function captureAdvice(source, id, message, ms, latency) {
  if (!canCalibrate(id)) return ''
  if (latency >= STALE_FRAME_MS) return '画面延迟较高，请先检查网络，等反馈恢复再做动作。'
  const q = message.capture_quality || {}
  if (message.capture_status === 'adjust') {
    source.lostSince = source.unfinishedSince = null
    return message.capture_hint || cycleCue(id)
  }
  const lost = !message.pose_detected || ['missing', 'unstable'].includes(message.capture_status)
  if (lost) {
    source.unfinishedSince = null
    if (source.lostSince == null) source.lostSince = ms
    const missing = missingCue(id, q)
    if (ms - source.lostSince >= STALE_FRAME_MS) {
      return '持续看不清动作，请先固定手机。' + (missing || '调整光线，侧身回到画面中央。')
    }
    return missing || (message.capture_status === 'unstable' ? '请固定手机，回到起始姿势再试。' : '')
  }
  source.lostSince = null
  const reasons = (message.result_quality || {}).reasons
  // 正常下放到回位之间也会短暂标记 incomplete，保留此时原有的逐帧动作提示。
  if (message.work !== false && Array.isArray(reasons) &&
      (reasons.includes('incomplete') || reasons.includes('no_complete_motion'))) {
    if (source.unfinishedSince == null) source.unfinishedSince = ms
    if (ms - source.unfinishedSince >= 4000) return cycleCue(id)
  } else source.unfinishedSince = null
  return ''
}

// 试做只读完整动作摘要，不使用单帧分数、姿势阶段或本地计时推算动作数。
function trialView(source, id, message, ms, slow, latency) {
  const advice = captureAdvice(source, id, message, ms, latency) ||
    (slow ? '采样偏慢，请检查网络，移到信号稳定的位置再试。' : '')
  const q = message.capture_quality || {}
  const quality = message.result_quality || {}
  const reasons = Array.isArray(quality.reasons) ? quality.reasons : []
  const count = message.summary && message.summary.final_count
  const fresh = latency >= 0 && latency < STALE_FRAME_MS && message.capture_ms === ms
  if (fresh && Number.isSafeInteger(count) && count > source.trialCount) source.trialCount = Math.min(2, count)
  const visible = fresh && message.pose_detected && Number.isInteger(q.required) &&
    q.required > 0 && q.visible === q.required && !['missing', 'unstable', 'adjust'].includes(message.capture_status)
  const done = source.trialCount === 2
  const clear = done && visible && !slow && quality.status === 'trusted' && !reasons.length
  let feedback = advice || (!visible && message.capture_hint) || cycleCue(id)
  if (done) {
    if (clear) feedback = q.basis === 'upper_body'
      ? '已识别两次上肢动作。若要观察全身，请改为侧拍，手脚都留在画面内。'
      : '已识别两次完整动作。请保持当前机位，正式训练将重新计次。'
    else if (!advice) {
      feedback = retryCue(id, quality) || '画面质量尚未确认，请固定手机，侧身完整入镜后重新试做。'
    }
  }
  return {
    trialCount: source.trialCount, feedback, captureLost: !visible || (done && !clear),
    liveStatus: done ? clear ? '试做完成' : '建议重试' : visible ? '正在试做' : '调整机位'
  }
}

module.exports = { TRIAL_MS, canCalibrate, cycleCue, captureAdvice, retryCue, trialView }
