const session = require('../../core/session.js')
const { today } = require('../../utils/energy.js')
const { getMeasurements, saveMeasurement, deleteMeasurement } = require('../../services/measurements.js')
const {
  FIRST, metrics, validDate, startDate, parseForm, formatForm, normalizeRecord, orderedRows, dashboard
} = require('../../utils/measurements.js')

const WINDOWS = [7, 30, 90]
const MAX_DAYS = 90
const cleared = {
  entries: [], trend: null, revision: 0, form: formatForm(), dirty: false,
  loading: false, busy: false, error: '', hint: ''
}

function confirm(title, content, confirmText) {
  return new Promise(resolve => wx.showModal({
    title, content, confirmText, confirmColor: '#a33219',
    success: result => resolve(result.confirm === true),
    fail: () => resolve(false)
  }))
}

Page({
  data: {
    ...cleared, metrics, windows: WINDOWS, first: FIRST, today: '', date: '',
    loggedIn: false, metric: 'weight_kg', days: 30
  },

  onShow() {
    const token = session.getToken()
    const sameOwner = token && token === this.owner
    const now = today()
    const date = sameOwner && (this.draft || this.data.date !== this.data.today) ? this.data.date : now
    if (!sameOwner) this.draft = null
    this.owner = token
    this.setData({ ...cleared, today: now, loggedIn: !!token, date })
    if (token) return this.load(date)
  },

  onHide() {
    this.request = null
    this.rows = []
    this.setData({ ...cleared })
  },
  onUnload() {
    this.request = this.draft = null
    this.owner = ''
    this.rows = []
  },
  async onPullDownRefresh() {
    try {
      if (!this.data.busy) await this.onShow()
    } finally { wx.stopPullDownRefresh() }
  },

  current(request) {
    if (!request || request !== this.request) return false
    if (session.isTokenCurrent(this.owner)) return true
    this.onUnload()
    this.setData({ ...cleared, loggedIn: false })
    return false
  },
  ready() {
    return this.current(this.request) && !!this.data.trend && !this.data.busy
  },
  login() { wx.navigateTo({ url: '/pages/login/login' }) },
  retry() { return this.load(this.data.date) },

  // 补记近期数据时仍显示截至今天的趋势。查看更早的记录时，窗口跟随所选日期。
  trendEnd(date, days) {
    const { today } = this.data
    return date >= startDate(today, days) ? today : date
  },

  async load(date) {
    if (!session.isTokenCurrent(this.owner) || !validDate(date, this.data.today)) return
    const end = this.trendEnd(date, this.data.days)
    const request = this.request = { date, end }
    this.rows = []
    this.setData({ ...cleared, date, loading: true })
    try {
      // Wait for a write which was in flight while the app was in the background.
      if (this.pending && this.pending.owner === this.owner) {
        await this.pending.task.catch(() => {})
        if (!this.current(request)) return
      }
      const result = await getMeasurements(end, MAX_DAYS)
      if (!this.current(request)) return
      if (!result || !result.success || result.end !== end || result.start !== startDate(end, MAX_DAYS) ||
          !Array.isArray(result.records)) throw new Error('请重新读取这段时间的测量记录')
      const rows = result.records.map(row => normalizeRecord(row, result.start, end))
      if (rows.some((row, i) => i && rows[i - 1].measured_on >= row.measured_on)) {
        throw new Error('测量日期重复或顺序有误，请重新加载')
      }
      this.renderRows(rows)
    } catch (error) {
      if (this.current(request)) this.setData({ loading: false, error: error.message || '读取失败，请重试' })
    }
  },

  renderRows(rows) {
    this.rows = rows
    const { date, days, metric } = this.data
    const row = rows.find(item => item.measured_on === date)
    const revision = row ? row.revision : 0
    const restore = this.draft && this.draft.date === date && this.draft.revision === revision
    const form = restore ? this.draft.form : formatForm(row)
    if (!restore) this.draft = null
    this.setData({
      ...dashboard(rows, this.request.end, days, metric), revision, form, dirty: !!restore,
      busy: false, loading: false, hint: ''
    })
  },

  changeView(event) {
    if (!this.ready()) return
    const choice = event.currentTarget.dataset
    const metric = metrics.some(m => m.key === choice.metric) ? choice.metric : this.data.metric
    const days = WINDOWS.includes(Number(choice.days)) ? Number(choice.days) : this.data.days
    const end = this.trendEnd(this.data.date, days)
    if (end !== this.request.end) {
      this.setData({ metric, days })
      return this.load(this.data.date)
    }
    this.setData({ metric, days, ...dashboard(this.rows, end, days, metric) })
  },

  selectDate(event) { return this.changeDate(event.detail.value) },
  backToday() { return this.changeDate(this.data.today) },
  editDay(event) { return this.changeDate(event.currentTarget.dataset.day, true) },
  async changeDate(date, scroll = false) {
    const request = this.request
    if (!this.current(request) || this.data.busy || !validDate(date, this.data.today)) return
    if (date !== this.data.date) {
      if (this.draft) {
        this.setData({ busy: true })
        const ok = await confirm('放弃未保存的修改？', '切换日期后，刚才填写的内容将不会保留。', '放弃修改')
        if (!this.current(request)) return
        this.setData({ busy: false })
        if (!ok) return
        this.draft = null
      }
      await this.load(date)
    }
    if (scroll && this.data.date === date && this.ready()) wx.pageScrollTo({ selector: '#editor', duration: 250 })
  },

  input(event) {
    const key = event.currentTarget.dataset.key
    if (!this.ready() || !metrics.some(m => m.key === key)) return
    const { date, revision } = this.data
    const form = { ...this.data.form, [key]: event.detail.value }
    // Keep an unfinished edit in this page's memory only, bound to the version it came from.
    this.draft = { date, revision, form }
    this.setData({ form, dirty: true, hint: '' })
  },

  save() {
    if (!this.ready() || !this.data.dirty) return
    let values
    try { values = parseForm(this.data.form) } catch (error) {
      this.setData({ hint: error.message })
      return
    }
    const existing = this.rows.find(row => row.measured_on === this.data.date)
    const removed = metrics.filter(m => existing && existing[m.key] != null && values[m.key] == null)
    const warning = removed.length ? '将清除当天的' + removed.map(m => m.name).join('、') + '。' : ''
    return this.write(values, warning)
  },
  remove() {
    if (!this.ready() || !this.data.revision) return
    return this.write(null, '当天的体重和围度记录将一起删除，无法恢复。')
  },
  async write(values, warning) {
    const request = this.request
    const { date, revision } = this.data
    this.setData({ busy: true, hint: '' })
    if (warning) {
      const ok = await confirm(values ? '清除部分测量值？' : '删除当天记录？',
        date + '\n' + warning, values ? '确认修改' : '确认删除')
      if (!this.current(request)) return
      if (!ok) return this.setData({ busy: false })
    }
    const task = values ? saveMeasurement(date, { ...values, revision }) : deleteMeasurement(date, revision)
    this.pending = { owner: this.owner, task }
    try {
      const result = await task
      if (!this.current(request)) return
      if (!result || !result.success || (!values && result.measured_on !== date)) throw new Error()
      const rows = this.rows.filter(row => row.measured_on !== date)
      if (values) {
        const row = normalizeRecord(result.record, date, date)
        rows.push(row)
        if (row[this.data.metric] == null) this.setData({ metric: metrics.find(m => row[m.key] != null).key })
      }
      this.draft = null
      this.renderRows(orderedRows(rows))
      wx.showToast({ title: values ? '已保存' : '已删除', icon: 'success' })
    } catch (error) {
      if (!this.current(request)) return
      // A timeout may mean the transaction committed. Re-read before enabling another write.
      wx.showToast({ title: error.statusCode === 409 ? '记录已变更，请重新核对' : '请核对最新记录后再试', icon: 'none' })
      return this.load(date)
    } finally {
      if (this.pending && this.pending.task === task) this.pending = null
    }
  }
})
