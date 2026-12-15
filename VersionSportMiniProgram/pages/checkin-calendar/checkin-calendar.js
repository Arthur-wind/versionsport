const { getCheckinCalendar } = require('../../services/checkins.js')

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六']

Page({
  data: {
    text: {
      heroTitle: '本月累计签到',
      heroUnit: '天',
      totalLabel: '累计签到',
      loginHint: '登录后即可查看你的累计签到日历',
      loginButton: '去登录',
      // emptyHint: '这个月还没有签到记录，去首页打卡后再来看看吧',
      loading: '正在加载签到日历...'
    },
    weekdays: WEEKDAY_LABELS,
    isLoggedIn: false,
    loading: false,
    displayYear: 0,
    displayMonth: 0,
    monthLabel: '',
    monthCheckinDays: 0,
    totalCheckinDays: 0,
    calendarDays: [],
    today: ''
  },

  onLoad() {
    const now = new Date()
    this.setData({
      displayYear: now.getFullYear(),
      displayMonth: now.getMonth() + 1
    })
    this.loadCalendar()
  },

  onShow() {
    this.loadCalendar()
  },

  resolveCurrentUserId() {
    const app = getApp()
    return app.isLoggedIn && app.isLoggedIn() ? Number(app.globalData.userId || 0) : 0
  },

  getMonthLabel(year, month) {
    return `${year}年${String(month).padStart(2, '0')}月`
  },

  buildCalendar(year, month, checkedDates = [], today = '') {
    const checkedSet = new Set((checkedDates || []).map((item) => String(item)))
    const firstDay = new Date(year, month - 1, 1).getDay()
    const daysInMonth = new Date(year, month, 0).getDate()
    const prevMonthDays = new Date(year, month - 1, 0).getDate()
    const cells = []

    for (let offset = firstDay - 1; offset >= 0; offset -= 1) {
      const day = prevMonthDays - offset
      const prevDate = new Date(year, month - 2, day)
      cells.push(this.createDayCell(prevDate, false, checkedSet, today))
    }

    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = new Date(year, month - 1, day)
      cells.push(this.createDayCell(date, true, checkedSet, today))
    }

    while (cells.length % 7 !== 0) {
      const nextDay = cells.length - (firstDay + daysInMonth) + 1
      const nextDate = new Date(year, month, nextDay)
      cells.push(this.createDayCell(nextDate, false, checkedSet, today))
    }

    return cells
  },

  createDayCell(date, inCurrentMonth, checkedSet, today) {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    const fullDate = `${year}-${month}-${day}`

    return {
      key: `${fullDate}-${inCurrentMonth ? 'current' : 'extra'}`,
      date: fullDate,
      day: Number(day),
      inCurrentMonth,
      checkedIn: inCurrentMonth && checkedSet.has(fullDate),
      isToday: fullDate === today
    }
  },

  async loadCalendar(year = this.data.displayYear, month = this.data.displayMonth) {
    const userId = this.resolveCurrentUserId()
    const monthLabel = this.getMonthLabel(year, month)

    if (!userId) {
      this.setData({
        isLoggedIn: false,
        loading: false,
        displayYear: year,
        displayMonth: month,
        monthLabel,
        monthCheckinDays: 0,
        totalCheckinDays: 0,
        calendarDays: this.buildCalendar(year, month, [], ''),
        today: ''
      })
      return
    }

    this.setData({ loading: true })
    try {
      const response = await getCheckinCalendar(userId, year, month)
      const normalizedYear = Number(response.year || year)
      const normalizedMonth = Number(response.month || month)
      const today = String(response.today || '')
      this.setData({
        isLoggedIn: true,
        loading: false,
        displayYear: normalizedYear,
        displayMonth: normalizedMonth,
        monthLabel: response.month_label || this.getMonthLabel(normalizedYear, normalizedMonth),
        monthCheckinDays: Number(response.month_checkin_days || 0),
        totalCheckinDays: Number(response.total_checkin_days || 0),
        calendarDays: this.buildCalendar(normalizedYear, normalizedMonth, response.checked_dates || [], today),
        today
      })
    } catch (error) {
      const isMissingApi = Number(error && error.statusCode) === 404 || String((error && error.message) || '').includes('404')
      this.setData({
        isLoggedIn: true,
        loading: false,
        displayYear: year,
        displayMonth: month,
        monthLabel,
        monthCheckinDays: 0,
        totalCheckinDays: 0,
        calendarDays: this.buildCalendar(year, month, [], ''),
        today: ''
      })
      wx.showToast({ title: isMissingApi ? '请先同步累计签到接口' : '签到日历加载失败', icon: 'none' })
    }
  },

  goPrevMonth() {
    let year = this.data.displayYear
    let month = this.data.displayMonth - 1
    if (month < 1) {
      month = 12
      year -= 1
    }
    this.loadCalendar(year, month)
  },

  goNextMonth() {
    let year = this.data.displayYear
    let month = this.data.displayMonth + 1
    if (month > 12) {
      month = 1
      year += 1
    }
    this.loadCalendar(year, month)
  },

  goToLogin() {
    wx.navigateTo({ url: '/pages/login/login' })
  },

  onDayTap(e) {
    const item = e.currentTarget.dataset.item || {}
    if (!item.inCurrentMonth || !item.date) return
    wx.showToast({ title: item.checkedIn ? `${item.date} 已签到` : `${item.date} 未签到`, icon: 'none' })
  }
})