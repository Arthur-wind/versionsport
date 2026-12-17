const { shiftDay } = require('./energy.js')

const FIRST = '1900-01-01'
const metrics = [
  { key: 'weight_kg', name: '体重', unit: 'kg' },
  { key: 'waist_cm', name: '腰围', unit: 'cm' },
  { key: 'hip_cm', name: '臀围', unit: 'cm' }
]

function validDate(day, last) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= FIRST && day <= last &&
    Number.isFinite(Date.parse(day + 'T00:00:00Z')) && shiftDay(day, 0) === day
}

function startDate(end, days) {
  const first = shiftDay(end, 1 - days)
  return first < FIRST ? FIRST : first
}

function parseForm(values) {
  const result = {}
  for (const field of metrics) {
    const value = values[field.key]
    const raw = value == null ? '' : String(value).trim()
    if (raw && (!/^\d{1,3}(\.\d)?$/.test(raw) || Number(raw) < 20 || Number(raw) > 300)) {
      throw new Error(field.name + '需为 20–300 ' + field.unit + '，最多一位小数')
    }
    result[field.key] = raw ? Number(raw) : null
  }
  if (metrics.every(field => result[field.key] == null)) throw new Error('请至少填写一项测量值')
  return result
}

function normalizeRecord(row, start, end) {
  if (!row || !validDate(row.measured_on, end) || row.measured_on < start ||
      !Number.isSafeInteger(row.revision) || row.revision < 1 ||
      metrics.some(field => row[field.key] === undefined)) throw new Error('测量记录不完整，请重新加载')
  return { measured_on: row.measured_on, revision: row.revision, ...parseForm(row) }
}

function formatForm(row) {
  const form = {}
  for (const { key } of metrics) form[key] = row && row[key] != null ? row[key].toFixed(1) : ''
  return form
}

function shortDate(day) { return day.slice(5).replace('-', '/') }

// Positions use calendar time. Dotted segments span unmeasured dates, never fabricated zeroes.
function plot(rows, field, start, end) {
  const samples = rows.filter(r => r[field.key] != null)
  const trend = { ...field, count: samples.length, start: shortDate(start), end: shortDate(end) }
  if (!samples.length) return trend
  const values = samples.map(r => r[field.key])
  const last = values[values.length - 1]
  const change = Math.round((last - values[0]) * 10) / 10
  trend.latest = last.toFixed(1)
  trend.lastDate = shortDate(samples[samples.length - 1].measured_on)
  trend.change = (change > 0 ? '+' : '') + change.toFixed(1)
  trend.firstDate = shortDate(samples[0].measured_on)
  if (samples.length < 2) return trend

  const min = Math.min(...values)
  const max = Math.max(...values)
  const padding = Math.max(0.5, (max - min) / 10)
  const low = Math.max(0, Math.floor((min - padding) * 10) / 10)
  const high = Math.ceil((max + padding) * 10) / 10
  trend.low = low.toFixed(1)
  trend.high = high.toFixed(1)
  const stamp = day => Date.parse(day + 'T00:00:00Z')
  const span = stamp(end) - stamp(start)
  trend.points = []
  trend.lines = []
  let previous
  for (const sample of samples) {
    const day = sample.measured_on
    const x = 518 * (stamp(day) - stamp(start)) / span
    const y = 178 * (high - sample[field.key]) / (high - low)
    const pos = 'left:' + x.toFixed(2) + 'rpx;top:' + y.toFixed(2) + 'rpx;'
    trend.points.push({ day, pos })
    if (previous) {
      const dx = x - previous.x
      const dy = y - previous.y
      const gap = day !== shiftDay(previous.day, 1)
      const length = Math.sqrt(dx * dx + dy * dy).toFixed(2)
      const angle = Math.atan2(dy, dx).toFixed(5)
      trend.lines.push({ day, gap, style: previous.pos + 'width:' + length + 'rpx;transform:rotate(' + angle + 'rad)' })
      if (gap) trend.hasGaps = true
    }
    previous = { day, x, y, pos }
  }
  return trend
}

function orderedRows(rows) {
  if (rows.every((row, i) => !i || rows[i - 1].measured_on <= row.measured_on)) return rows
  return rows.slice().sort((a, b) => a.measured_on.localeCompare(b.measured_on))
}

function dashboard(rows, date, days, metric) {
  const start = startDate(date, days)
  const subset = orderedRows(rows).filter(row => row.measured_on >= start && row.measured_on <= date)
  const trend = plot(subset, metrics.find(field => field.key === metric), start, date)
  const entries = subset.reverse().map(row => ({
    day: row.measured_on,
    values: metrics.map(({ key }) => ({ key, value: row[key] == null ? '—' : row[key].toFixed(1) }))
  }))
  return { trend, entries }
}

module.exports = { FIRST, metrics, validDate, startDate, parseForm, formatForm, normalizeRecord, orderedRows, dashboard }
