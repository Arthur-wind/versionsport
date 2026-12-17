const { getWeeklyReport } = require('../../services/slim.js')
const { vipAccess, isDay, rangeText } = require('../../utils/slim.js')
const { shiftDay, durationLabel } = require('../../utils/energy.js')

const defaults = { offset: 0 }
const reset = { report: null, loading: false, error: '' }
const invalid = '周报数据不完整，请重新加载'

function amount(value) {
  // 测量值及摄入量来自数据库小数。在不同版本的服务上也可能返回十进制字符串。
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) value = Number(value)
  if (!Number.isFinite(value)) throw new Error(invalid)
  return value
}

function measurement(row, name, unit) {
  if (!row || !Number.isInteger(row.count) || row.count < 0) throw new Error(invalid)
  if (!row.count) return { name, value: '未记录', change: '' }
  const last = amount(row.last) + ' ' + unit
  if (row.count === 1) return { name, value: last, change: '仅 1 次' }
  const delta = amount(row.delta)
  return {
    name, value: amount(row.first) + ' → ' + last,
    change: delta === 0 ? '持平' : (delta > 0 ? '+' : '') + delta + ' ' + unit
  }
}

function calendar(result) {
  const { start_date: start, through_date: through, end_date: end, days } = result
  if (!isDay(start) || !isDay(through) || shiftDay(start, 6) !== end || through < start || through > end ||
      !Array.isArray(days)) throw new Error(invalid)
  const peak = Math.max(...days.map(d => amount(d.duration_seconds)))
  return Array.from('一二三四五六日', (weekday, i) => {
    const date = shiftDay(start, i)
    if (date > through) return { weekday, future: true, minutes: '—', height: 0, label: date + '，尚未到来' }
    const row = days[i]
    if (!row || date !== row.date || typeof row.has_meals !== 'boolean') throw new Error(invalid)
    const seconds = amount(row.duration_seconds)
    return {
      weekday, hasMeals: row.has_meals,
      height: seconds > 0 ? Math.max(5, Math.round(seconds / peak * 100)) : 0,
      minutes: seconds > 0 && seconds < 60 ? '<1' : Math.round(seconds / 60),
      label: date + '，训练 ' + row.sessions + ' 场，' + (seconds ? durationLabel(seconds) : '0 分钟') +
        (row.has_meals ? '，已记饮食' : '，未记饮食')
    }
  })
}

function formatReport(result) {
  const counts = ['sessions', 'active_days', 'plans_total', 'plans_completed', 'meal_days']
  if (!result || !result.success || counts.some(key => !Number.isInteger(result[key]) || result[key] < 0) ||
      result.plans_completed > result.plans_total) throw new Error(invalid)
  const seconds = amount(result.duration_seconds)
  const consumption = result.exercise_kcal === null ? '缺少训练时体重' : '约 ' + amount(result.exercise_kcal) + ' 千卡'
  return {
    days: calendar(result),
    range: rangeText(result.start_date, result.end_date),
    through: result.through_date.slice(5).replace('-', '/'),
    sessions: result.sessions, active: result.active_days,
    duration: seconds ? durationLabel(seconds).trim() : '0 分钟',
    burn: result.sessions ? consumption : '未记录运动',
    completed: result.plans_completed, total: result.plans_total,
    progress: result.plans_total ? Math.round(result.plans_completed / result.plans_total * 100) : 0,
    mealDays: result.meal_days,
    intake: result.meal_days ? amount(result.intake_kcal) + ' 千卡' : '未记录',
    metrics: [measurement(result.weight, '体重', 'kg'), measurement(result.waist, '腰围', 'cm')],
    highlights: Array.isArray(result.highlights) ? result.highlights : []
  }
}

Page({
  data: {
    ...defaults, ...reset, access: 'checking', benefit: '每周减脂报告', intro: '按周回看你的记录',
    features: ['查看一周运动时长、训练场次和计划完成情况。', '汇总已记饮食，对比体重和腰围的首末测量值。']
  },
  ...vipAccess(reset, defaults),

  onGranted() { return this.loadWeek(this.data.offset) },

  async onPullDownRefresh() {
    try {
      await this.onShow()
    } finally {
      wx.stopPullDownRefresh()
    }
  },

  async loadWeek(offset) {
    const view = this.view
    if (this.data.access !== 'vip' || !this.current(view) || !Number.isInteger(offset) || offset < -52 || offset > 0) return
    const request = view.request = getWeeklyReport(offset)
    const current = () => this.current(view) && view.request === request
    this.setData({ ...reset, loading: true, offset })
    try {
      const result = await request
      if (current()) this.setData({ report: formatReport(result) })
    } catch (error) {
      if (current() && !this.accessDenied(error)) this.setData({ error: error.message || '周报暂时无法加载' })
    } finally {
      if (current()) this.setData({ loading: false })
    }
  },

  previous() { return this.loadWeek(this.data.offset - 1) },
  next() { return this.loadWeek(this.data.offset + 1) },
  thisWeek() { return this.loadWeek(0) },
  retryReport() { return this.loadWeek(this.data.offset) },
  measure() { wx.navigateTo({ url: '/pages/measurements/measurements' }) }
})
