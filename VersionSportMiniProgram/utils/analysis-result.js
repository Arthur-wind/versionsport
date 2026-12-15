const { scoreLabelMap, scoreOrder } = require('./exercises.js')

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

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function inlineMarkdown(text) {
  let out = escapeHtml(text)
  out = out.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/\*(.+?)\*/g, '<em>$1</em>')
  out = out.replace(/`(.+?)`/g, '<code>$1</code>')
  return out
}

function markdownToHtml(text, emptyText = '暂无建议') {
  const lines = String(text || '').slice(0, 2000).split(/\r?\n/)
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
      html += `<li>${inlineMarkdown(body)}</li>`
      return
    }

    if (inList) {
      html += '</ul>'
      inList = false
    }
    html += `<p>${inlineMarkdown(trimmed)}</p>`
  })

  if (inList) html += '</ul>'
  return html || `<p>${escapeHtml(emptyText)}</p>`
}

function getDetailedScores(result = {}, isVideo = false) {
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
}

function getScoreLevelClass(score) {
  if (score >= 90) return 'score-excellent'
  if (score >= 75) return 'score-good'
  if (score >= 60) return 'score-fair'
  return 'score-poor'
}

function buildScoreItems(detailedScores = {}, mainScore, totalLabel = '总分') {
  const items = []
  scoreOrder.forEach((key) => {
    if (detailedScores[key] === undefined) return
    const score = Math.round(Number(detailedScores[key]) || 0)
    items.push({
      name: scoreLabelMap[key] || key,
      score,
      levelClass: getScoreLevelClass(score)
    })
  })
  items.push({
    name: totalLabel,
    score: Math.round(Number(mainScore) || 0),
    levelClass: getScoreLevelClass(mainScore)
  })
  return items
}

module.exports = {
  formatMonthDayTime,
  escapeHtml,
  inlineMarkdown,
  markdownToHtml,
  getDetailedScores,
  getScoreLevelClass,
  buildScoreItems
}
