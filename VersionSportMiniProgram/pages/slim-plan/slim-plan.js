const { previewSlimPlan, saveSlimPlan } = require('../../services/slim.js')
const { vipAccess, isDay, rangeText } = require('../../utils/slim.js')
const { durationLabel, dateLabel, shiftDay } = require('../../utils/energy.js')

const fields = [
  { key: 'goal', title: '训练重点', options: [
    { value: 'balanced', label: '均衡减脂' },
    { value: 'strength', label: '侧重力量' },
    { value: 'cardio', label: '侧重心肺' }
  ] },
  { key: 'level', title: '运动基础', options: [
    { value: 'beginner', label: '刚开始练' },
    { value: 'regular', label: '经常运动' }
  ] },
  { key: 'minutes', title: '单次可用时间', hint: '含准备和休息',
    options: [5, 8, 12].map(value => ({ value, label: value + ' 分钟' })) },
  { key: 'days_per_week', title: '未来 7 天练几天', hint: '含已安排的训练日',
    options: [2, 3, 4].map(value => ({ value, label: value + ' 天' })) }
]
const defaults = { choices: { goal: 'balanced', level: 'beginner', minutes: 8, days_per_week: 3, low_impact: true } }
const reset = { preview: null, busy: false, error: '', saved: 0, checkPlans: false }
const invalid = '计划数据不完整，请重新预览'

function movement(item) {
  if (!item.exercise_name || !Array.isArray(item.sets) || !item.sets.length ||
      item.sets.some(s => !Number.isInteger(s.duration_seconds) || s.duration_seconds <= 0)) {
    throw new Error(invalid)
  }
  const times = item.sets.map(s => s.duration_seconds)
  const detail = new Set(times).size === 1
    ? times.length + ' 组 × ' + times[0] + ' 秒'
    : times.map(t => t + ' 秒').join('、')
  return item.exercise_name + '  ' + detail
}

function formatPreview(result, choices) {
  if (!result || !result.success || !isDay(result.start_date) || shiftDay(result.start_date, 6) !== result.end_date ||
      !Array.isArray(result.days) || result.days.length !== 7 || (result.training_count && !result.preview_key)) {
    throw new Error(invalid)
  }
  const days = result.days.map((row, index) => {
    const { date, kind, title, items, total_duration_seconds: active, elapsed_seconds: elapsed } = row
    if (date !== shiftDay(result.start_date, index) || !['training', 'rest', 'occupied'].includes(kind)) {
      throw new Error(invalid)
    }
    const day = { date, weekday: dateLabel(date).slice(-2), label: date.slice(5).replace('-', '/'), kind }
    if (kind !== 'training') return { ...day, title: kind === 'rest' ? '休息日' : '保留已有计划' }
    if (!Array.isArray(items) || !items.length || !Number.isFinite(active) || active <= 0 ||
        !Number.isFinite(elapsed) || elapsed < active || elapsed > choices.minutes * 60) throw new Error(invalid)
    return {
      ...day, title, moves: items.map(movement), active: durationLabel(active).trim(), elapsed: durationLabel(elapsed).trim()
    }
  })
  const added = days.filter(item => item.kind === 'training').length
  const occupied = days.filter(item => item.kind === 'occupied').length
  if (added !== result.training_count || added !== Math.max(0, choices.days_per_week - occupied)) throw new Error(invalid)
  return {
    days, added, occupied, range: rangeText(result.start_date, result.end_date),
    summary: fields.map(f => f.options.find(opt => opt.value === choices[f.key]).label).join(' · ')
  }
}

function confirmSave(preview) {
  const dates = preview.days.filter(d => d.kind === 'training').map(d => d.label).join('、')
  return new Promise(resolve => wx.showModal({
    title: '添加 ' + preview.added + ' 个训练计划？',
    content: '将安排在 ' + dates + '，已有计划保持不变。添加后可在「我的计划」开始跟练。',
    confirmColor: '#175744', confirmText: '确认添加',
    success: response => resolve(response.confirm === true), fail: () => resolve(false)
  }))
}

function scrollTop() {
  if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 })
}

Page({
  data: {
    ...reset, ...defaults, fields, access: 'checking', benefit: '个性化减脂计划', intro: '把运动排进接下来的 7 天',
    features: ['根据运动基础、训练重点和空闲时间安排动作。', '保留已有计划，预览后再添加新的训练日。']
  },
  ...vipAccess(reset, defaults),

  onGranted() {
    // 切入后台后，已经发出的添加请求仍可能成功。先核对结果，再允许生成新计划。
    if (this.pending && this.pending.token === this.view.token) return this.finishSave(this.view, this.pending)
    this.pending = null
  },

  selectOption(event) {
    if (this.data.busy || this.data.preview || this.data.access !== 'vip' || !this.current(this.view)) return
    const { key, index } = event.currentTarget.dataset
    const field = fields.find(item => item.key === key)
    const option = field && field.options[Number(index)]
    if (option) this.setData({ choices: { ...this.data.choices, [key]: option.value }, error: '' })
  },

  setImpact(event) {
    if (this.data.busy || this.data.preview || this.data.access !== 'vip' || !this.current(this.view)) return
    this.setData({ choices: { ...this.data.choices, low_impact: event.detail.value === true }, error: '' })
  },

  async generate() {
    const view = this.view
    if (!this.current(view) || this.data.access !== 'vip' || this.data.busy || this.data.preview || this.data.saved) return
    this.setData({ busy: true, error: '', checkPlans: false })
    const choices = this.data.choices
    try {
      const result = await previewSlimPlan(choices)
      if (!this.current(view)) return
      const preview = formatPreview(result, choices)
      view.key = result.preview_key
      this.setData({ preview }, scrollTop)
    } catch (error) {
      if (this.current(view) && !this.accessDenied(error)) this.setData({ error: error.message || '预览失败，请重试' })
    } finally {
      if (this.current(view)) this.setData({ busy: false })
    }
  },

  edit() {
    if (this.data.busy || !this.current(this.view)) return
    this.view.key = null
    this.setData(reset, scrollTop)
  },

  async save() {
    const view = this.view
    const { access, preview, busy, choices } = this.data
    if (access !== 'vip' || busy || !preview || !preview.added || !this.current(view) || !view.key) return
    this.setData({ busy: true, error: '' })
    const confirmed = await confirmSave(preview)
    if (!this.current(view)) return
    if (!confirmed) return this.setData({ busy: false })
    const pending = this.pending = {
      token: view.token, added: preview.added, task: saveSlimPlan(choices, view.key)
    }
    view.key = null
    return this.finishSave(view, pending)
  },

  async finishSave(view, pending) {
    this.setData({ busy: true })
    try {
      const result = await pending.task
      if (!this.current(view)) return
      if (!result || !result.success || !Array.isArray(result.plan_ids) || result.plan_ids.length !== pending.added) {
        throw new Error('请核对添加结果')
      }
      this.setData({ ...reset, saved: pending.added }, scrollTop)
      this.openPlans()
    } catch (error) {
      if (!this.current(view)) return
      if (this.accessDenied(error)) {
        this.pending = null
        return
      }
      const conflict = error.statusCode === 409
      this.setData({
        ...reset, checkPlans: !conflict,
        error: conflict ? '日期或已有安排已变化，请重新预览。' : '未能确认添加结果，请先查看「我的计划」，避免重复添加。'
      })
    } finally {
      if (this.view === view && this.pending === pending) this.pending = null
    }
  },

  openPlans() {
    if (this.current(this.view)) wx.redirectTo({ url: '/pages/training-plan/training-plan?tab=plans' })
  }
})
