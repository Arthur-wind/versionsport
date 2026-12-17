const session = require('../../core/session.js')
const { listRecords, removeRecord } = require('../../services/privacy.js')
const { today, shiftDay, dateLabel, durationLabel } = require('../../utils/energy.js')

const FIRST_DAY = '1900-01-01'

function recordCard(record) {
  const { id, time, kind, size, names, duration_seconds: seconds } = record
  if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(size) || size < 1 ||
      !Array.isArray(names) || !names.length || !names.every(name => typeof name === 'string' && name.trim()) ||
      !['计划训练', '计时训练', '照片快评'].includes(kind) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new Error('记录信息不完整，请重新加载')
  }
  return {
    id, time, kind, size,
    names: names.join('、'),
    duration: seconds > 0 ? durationLabel(seconds).trim() : '',
    photo: kind === '照片快评'
  }
}

function confirmRemoval(date, record) {
  const { time, kind, names, size, photo } = record
  return new Promise(resolve => {
    wx.showModal({
      title: photo ? '删除这次照片快评？' : '删除整场训练？',
      content: date + ' ' + time + ' · ' + kind + '\n' + names + '\n\n共 ' + size +
        ' 条记录，删除后无法恢复。计划完成状态和签到奖励不变。',
      confirmText: '确认删除', confirmColor: '#a33219', cancelText: '取消',
      success: result => resolve(result.confirm === true),
      fail: () => resolve(false)
    })
  })
}

Page({
  data: {
    loggedIn: false, loading: false, error: '', busyId: 0,
    firstDay: FIRST_DAY, today: '', date: '', label: '', records: [], total: 0
  },

  onShow() {
    const current = today()
    const token = session.getToken()
    const date = this.owner === token && this.data.date && this.data.date !== this.data.today
      ? this.data.date : current
    this.owner = token
    this.setData({ loggedIn: !!token, today: current, busyId: 0, error: '', loading: false, records: [], total: 0 })
    if (token) return this.loadDay(date)
  },

  onHide() {
    this.request = null
    this.setData({ records: [], total: 0, busyId: 0 })
  },

  onUnload() {
    this.request = null
    this.owner = ''
  },

  async onPullDownRefresh() {
    try {
      if (!this.data.busyId) await this.onShow()
    } finally {
      wx.stopPullDownRefresh()
    }
  },

  current(request) {
    if (!request || request !== this.request) return false
    if (session.isTokenCurrent(this.owner)) return true
    // 同一账号重新登录也可能改变会话。旧确认框和列表在新会话下均不可复用。
    this.request = null
    this.setData({ loggedIn: false, records: [], total: 0, busyId: 0, loading: false })
    return false
  },

  async loadDay(date) {
    if (this.data.busyId || (this.request && !this.current(this.request)) || !session.isTokenCurrent(this.owner)) return
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < FIRST_DAY || date > this.data.today) return
    const stamp = Date.parse(date + 'T00:00:00Z')
    if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== date) return
    const request = this.request = { date }
    this.setData({
      date, label: dateLabel(date, date.slice(0, 4) !== this.data.today.slice(0, 4)),
      records: [], total: 0, loading: true, error: ''
    })
    try {
      // 切到后台时已发出的删除无法撤销，返回本页时等它结束再读取同一天。
      const pending = this.pendingRemoval
      if (pending && pending.token === this.owner && pending.date === date) {
        await pending.task.catch(() => {})
        if (!this.current(request)) return
      }
      const result = await listRecords(date)
      if (!this.current(request)) return
      if (!result || !result.success || result.date !== date || !Array.isArray(result.records)) {
        throw new Error('未能确认当天的记录，请重新加载')
      }
      const records = result.records.map(recordCard)
      if (new Set(records.map(item => item.id)).size !== records.length) throw new Error('记录重复，请重新加载')
      this.setData({ records, total: records.reduce((sum, item) => sum + item.size, 0) })
    } catch (error) {
      if (this.current(request)) this.setData({ error: error.message || '暂时无法加载运动记录' })
    } finally {
      if (this.current(request)) this.setData({ loading: false })
    }
  },

  retry() { return this.loadDay(this.data.date) },
  pickDate(event) { return this.loadDay(event.detail.value) },
  backToday() { return this.loadDay(this.data.today) },

  stepDate(event) {
    const step = Number(event.currentTarget.dataset.step)
    if (step === 1 || step === -1) return this.loadDay(shiftDay(this.data.date, step))
  },

  async deleteRecord(event) {
    const request = this.request
    if (!this.current(request) || this.data.loading || this.data.busyId) return
    const id = Number(event.currentTarget.dataset.id)
    const record = this.data.records.find(item => item.id === id)
    if (!record) return
    this.setData({ busyId: id })
    let removal
    try {
      const confirmed = await confirmRemoval(request.date, record)
      if (!confirmed || !this.current(request)) return
      removal = { token: this.owner, date: request.date, task: removeRecord(record.id, record.size) }
      this.pendingRemoval = removal
      const result = await removal.task
      if (!this.current(request)) return
      if (!result || !result.success || result.removed !== record.size) throw new Error('请刷新核对删除结果')
      this.setData({
        records: this.data.records.filter(item => item.id !== id),
        total: this.data.total - record.size
      })
      wx.showToast({ title: '已删除 ' + record.size + ' 条记录', icon: 'success' })
    } catch (error) {
      if (!this.current(request)) return
      // 记录已变更或请求超时时，重新读取服务端状态，不自动重试删除。
      const message = error.statusCode === 409 ? '记录已变更，请重新确认'
        : error.statusCode === 404 ? '该记录已不存在' : '请核对最新记录后再试'
      wx.showToast({ title: message, icon: 'none' })
      this.setData({ busyId: 0 })
      return this.loadDay(request.date)
    } finally {
      if (this.pendingRemoval === removal) this.pendingRemoval = null
      if (this.current(request)) this.setData({ busyId: 0 })
    }
  }
})
