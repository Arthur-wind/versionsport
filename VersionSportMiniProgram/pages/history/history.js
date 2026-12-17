const { getExerciseHistorySummary } = require('../../services/records.js')
const { exerciseLabelMap } = require('../../utils/exercises.js')

const RANGE_OPTIONS = [
  { id: 'today', label: '今日' },
  { id: 'week', label: '近一周' },
  { id: 'month', label: '近一月' }
]

function createEmptyScoreTrend() {
  return {
    activeDays: 0,
    startScore: '0',
    latestScore: '0',
    highestScore: '0',
    lowestScore: '0',
    changeLabel: '0.0',
    trendDirection: 'flat',
    changeToneClass: 'trend-flat',
    directionText: '持平'
  }
}

Page({
  data: {
    text: {
      heroTitle: '训练日记',
      heroDesc: '',
      summarySuffix: '训练概况',
      countLabel: '训练场次',
      durationLabel: '时长（分钟）',
      scoreLabel: '平均分',
      sectionTitle: '动作记录',
      sectionDesc: '这段时间每个动作的完成情况。',
      metricDuration: '时长',
      metricScore: '平均分',
      durationChartTitle: '每天练了多久',
      durationChartDesc: '看看自己有没有松懈。',
      scoreChartTitle: '动作质量变化',
      scoreChartDesc: '分数越高动作越标准。',
      scoreTrendTitle: '质量趋势',
      scoreTrendDesc: '跟最开始比起来进步了多少。',
      latestScore: '最近得分',
      scoreChange: '进步了多少',
      bestScore: '最好成绩',
      loading: '翻记录中...',
      loginHint: '登录后才能看自己的训练记录。',
      emptyLoggedIn: '这段时间还没有训练，快去练一组。',
      emptyLoggedOut: '登录后查看你的训练之旅。',
      durationChartEmpty: '这段时间还没有训练时长可以看。',
      scoreChartEmpty: '这段时间还没有评分记录可以看。',
      loadError: '记录没拿到，下拉试试。',
      chartError: '图表没画出来，下拉重试。',
      unknownExercise: '未知动作',
      timesUnit: '次',
      minuteUnit: '分钟',
      scoreUnit: '分'
    },
    rangeOptions: RANGE_OPTIONS,
    currentRange: 'today',
    currentRangeLabel: '今日',
    currentUserId: 0,
    isLoggedIn: false,
    loading: false,
    summary: { count: 0, durationMinutes: '0', avgScore: '—' },
    exerciseStats: [],
    dailyDuration: [],
    dailyScore: [],
    scoreTrend: createEmptyScoreTrend(),
    emptyStateText: '请先登录后查看你的运动记录。',
    durationChartEmptyText: '当前时间范围内还没有可展示的训练时长数据。',
    scoreChartEmptyText: '当前时间范围内还没有可展示的评分趋势数据。',
    chartWidth: 300,
    chartHeight: 220,
    canDrawDurationChart: false,
    canDrawScoreChart: false
  },

  onLoad() {
    this.hasLoaded = false
    this.initializePage()
  },

  onShow() {
    if (this.hasLoaded) this.fetchHistorySummary()
  },

  initializePage() {
    const systemInfo = wx.getSystemInfoSync()
    // 两侧各 30rpx 页边距和 28rpx 卡片内边距，保持绘图坐标与画布一致。
    const chartWidth = Math.floor(systemInfo.windowWidth * (750 - 2 * (30 + 28)) / 750)
    const currentUserId = this.resolveCurrentUserId()
    const isLoggedIn = currentUserId > 0

    this.setData({
      currentUserId,
      isLoggedIn,
      chartWidth,
      chartHeight: 220,
      emptyStateText: isLoggedIn ? this.data.text.emptyLoggedIn : this.data.text.emptyLoggedOut,
      durationChartEmptyText: this.data.text.durationChartEmpty,
      scoreChartEmptyText: this.data.text.scoreChartEmpty
    }, () => this.fetchHistorySummary())
  },

  resolveCurrentUserId() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) return 0
    const numericUserId = Number(app.globalData.userId || 0)
    return Number.isFinite(numericUserId) && numericUserId > 0 ? numericUserId : 0
  },

  onRangeChange(e) {
    const nextRange = e.currentTarget.dataset.range
    if (!nextRange || nextRange === this.data.currentRange) return

    this.setData({
      currentRange: nextRange,
      currentRangeLabel: this.getRangeLabel(nextRange)
    }, () => this.fetchHistorySummary())
  },

  getRangeLabel(range) {
    const current = RANGE_OPTIONS.find((item) => item.id === range)
    return current ? current.label : '今日'
  },

  resetHistoryState(isLoggedIn = false, emptyText = '') {
    this.setData({
      loading: false,
      isLoggedIn,
      summary: { count: 0, durationMinutes: '0', avgScore: '—' },
      exerciseStats: [],
      dailyDuration: [],
      dailyScore: [],
      scoreTrend: createEmptyScoreTrend(),
      canDrawDurationChart: false,
      canDrawScoreChart: false,
      emptyStateText: emptyText || (isLoggedIn ? this.data.text.emptyLoggedIn : this.data.text.emptyLoggedOut),
      durationChartEmptyText: this.data.text.durationChartEmpty,
      scoreChartEmptyText: this.data.text.scoreChartEmpty
    })
  },

  async fetchHistorySummary() {
    const currentUserId = this.resolveCurrentUserId()
    const isLoggedIn = currentUserId > 0

    this.setData({
      loading: isLoggedIn,
      currentUserId,
      isLoggedIn
    })

    if (!isLoggedIn) {
      this.resetHistoryState(false, this.data.text.emptyLoggedOut)
      this.hasLoaded = true
      return
    }

    try {
      const response = await getExerciseHistorySummary(currentUserId, this.data.currentRange)
      if (!response || response.success === false) {
        throw new Error((response && (response.message || response.error)) || '获取运动记录失败')
      }

      const summary = this.normalizeSummary(response.summary || {})
      const exerciseStats = this.decorateExerciseStats(response.exercise_stats || [])
      const dailyDuration = (response.daily_duration || []).map((item) => ({
        date: item.date,
        durationMinutes: Number(item.duration_minutes) || 0
      }))
      const dailyScore = (response.daily_score || [])
        .filter((item) => Number(item.session_count || 0) > 0)
        .map((item) => ({
          date: item.date,
          avgScore: Number(item.avg_score) || 0,
          sessionCount: Number(item.session_count) || 0
        }))
      const scoreTrend = this.normalizeScoreTrend(response.score_trend || {})
      const canDrawDurationChart = this.data.currentRange !== 'today' && Number(summary.count || 0) > 0 && dailyDuration.length > 0
      const canDrawScoreChart = this.data.currentRange !== 'today' && dailyScore.length > 0

      this.setData({
        loading: false,
        summary,
        exerciseStats,
        dailyDuration,
        dailyScore,
        scoreTrend,
        canDrawDurationChart,
        canDrawScoreChart,
        emptyStateText: this.data.text.emptyLoggedIn,
        durationChartEmptyText: this.data.text.durationChartEmpty,
        scoreChartEmptyText: this.data.text.scoreChartEmpty
      }, () => {
        this.hasLoaded = true
        if (this.data.currentRange !== 'today') {
          setTimeout(() => this.drawCharts(), 60)
        }
      })
    } catch (error) {
      console.error('history load failed:', error)
      this.resetHistoryState(true, this.data.text.loadError)
      this.hasLoaded = true
      wx.showToast({ title: error.message || '加载失败', icon: 'none' })
    }
  },

  normalizeSummary(summary) {
    return {
      count: Number(summary.count || 0),
      durationMinutes: this.formatNumber(summary.duration_minutes || 0),
      avgScore: summary.avg_score == null ? '—' : this.formatNumber(summary.avg_score)
    }
  },

  normalizeScoreTrend(trend) {
    const direction = String(trend.trend_direction || 'flat')
    const directionTextMap = {
      up: '上升',
      down: '下降',
      flat: '持平'
    }
    const toneClassMap = {
      up: 'trend-up',
      down: 'trend-down',
      flat: 'trend-flat'
    }

    return {
      activeDays: Number(trend.active_days || 0),
      startScore: this.formatNumber(trend.start_score || 0),
      latestScore: this.formatNumber(trend.latest_score || 0),
      highestScore: this.formatNumber(trend.highest_score || 0),
      lowestScore: this.formatNumber(trend.lowest_score || 0),
      changeLabel: String(trend.change_label || '0.0'),
      trendDirection: direction,
      changeToneClass: toneClassMap[direction] || 'trend-flat',
      directionText: directionTextMap[direction] || '持平'
    }
  },

  decorateExerciseStats(stats) {
    const maxDuration = stats.reduce((max, item) => Math.max(max, Number(item.duration_minutes) || 0), 0)

    return stats.map((item) => {
      const durationMinutes = Number(item.duration_minutes) || 0
      const avgScore = Number(item.avg_score) || 0
      const sessions = Number(item.sessions) || 0
      return {
        exerciseType: item.exercise_type,
        name: exerciseLabelMap[item.exercise_type] || item.exercise_type || this.data.text.unknownExercise,
        sessionsText: `${sessions} ${this.data.text.timesUnit}`,
        durationText: `${this.formatNumber(durationMinutes)} ${this.data.text.minuteUnit}`,
        scoreText: item.avg_score == null ? '未评分' : `${this.formatNumber(avgScore)} ${this.data.text.scoreUnit}`,
        durationWidth: this.toBarWidth(durationMinutes, maxDuration || 1),
        scoreWidth: this.toBarWidth(avgScore, 100)
      }
    })
  },

  formatNumber(value) {
    const numericValue = Number(value) || 0
    return Number.isInteger(numericValue) ? String(numericValue) : numericValue.toFixed(1)
  },

  toBarWidth(value, maxValue) {
    const numericValue = Number(value) || 0
    const numericMax = Number(maxValue) || 0
    if (numericValue <= 0 || numericMax <= 0) return '0%'
    const percent = Math.round((numericValue / numericMax) * 100)
    return `${Math.min(Math.max(percent, 10), 100)}%`
  },

  formatDateLabel(dateText) {
    const parts = String(dateText || '').split('-')
    if (parts.length !== 3) return String(dateText || '')
    return `${parts[1]}/${parts[2]}`
  },

  drawCharts() {
    try {
      if (this.data.canDrawDurationChart) {
        this.drawLineChart('historyDurationChart', this.data.dailyDuration, {
          width: this.data.chartWidth,
          height: this.data.chartHeight,
          valueKey: 'durationMinutes',
          lineColors: ['#288060', '#175744'],
          areaColors: ['rgba(40,128,96,.22)', 'rgba(40,128,96,.02)'],
          axisType: 'duration'
        })
      }

      if (this.data.canDrawScoreChart) {
        this.drawLineChart('historyScoreChart', this.data.dailyScore, {
          width: this.data.chartWidth,
          height: this.data.chartHeight,
          valueKey: 'avgScore',
          lineColors: ['#ed8c4f', '#ab4a1f'],
          areaColors: ['rgba(237,140,79,.22)', 'rgba(237,140,79,.02)'],
          axisType: 'score'
        })
      }
    } catch (error) {
      console.error('draw charts failed:', error)
      wx.showToast({ title: this.data.text.chartError, icon: 'none' })
    }
  },

  resolveAxis(points, valueKey, axisType) {
    const values = points.map((item) => Number(item[valueKey]) || 0)
    if (!values.length) {
      return { min: 0, max: 1, steps: 4 }
    }

    if (axisType === 'score') {
      let minValue = Math.min.apply(null, values)
      let maxValue = Math.max.apply(null, values)
      minValue = Math.max(0, Math.floor((minValue - 5) / 5) * 5)
      maxValue = Math.min(100, Math.ceil((maxValue + 5) / 5) * 5)
      if (maxValue <= minValue) {
        minValue = Math.max(0, minValue - 5)
        maxValue = Math.min(100, maxValue + 5)
      }
      if (maxValue <= minValue) {
        maxValue = minValue + 10
      }
      return { min: minValue, max: maxValue, steps: 4 }
    }

    const maxValue = Math.max.apply(null, values.concat([1]))
    const axisMax = maxValue <= 5 ? Math.max(1, Math.ceil(maxValue)) : Math.ceil(maxValue / 5) * 5
    return { min: 0, max: axisMax, steps: 4 }
  },

  drawLineChart(canvasId, points, options = {}) {
    if (!points.length) return

    const width = options.width || this.data.chartWidth
    const height = options.height || this.data.chartHeight
    const valueKey = options.valueKey || 'value'
    const axis = this.resolveAxis(points, valueKey, options.axisType)
    const padding = { left: 50, right: 20, top: 24, bottom: 42 }
    const plotWidth = width - padding.left - padding.right
    const plotHeight = height - padding.top - padding.bottom
    const ctx = wx.createCanvasContext(canvasId)

    ctx.clearRect(0, 0, width, height)
    ctx.setFillStyle('#ffffff')
    ctx.fillRect(0, 0, width, height)
    ctx.setFontSize(10)
    ctx.setLineWidth(1)
    ctx.setStrokeStyle('#e9ede9')
    ctx.setFillStyle('#60766b')
    ctx.setTextAlign('right')

    for (let step = 0; step <= axis.steps; step += 1) {
      const y = padding.top + (plotHeight / axis.steps) * step
      const axisValue = axis.max - ((axis.max - axis.min) / axis.steps) * step
      const value = this.formatNumber(axisValue)
      ctx.beginPath()
      ctx.moveTo(padding.left, y)
      ctx.lineTo(width - padding.right, y)
      ctx.stroke()
      ctx.fillText(value, padding.left - 10, y + 3)
    }

    ctx.setStrokeStyle('#ceded2')
    ctx.beginPath()
    ctx.moveTo(padding.left, padding.top)
    ctx.lineTo(padding.left, height - padding.bottom)
    ctx.lineTo(width - padding.right, height - padding.bottom)
    ctx.stroke()

    const pointPositions = points.map((item, index) => {
      const numericValue = Number(item[valueKey]) || 0
      const denominator = axis.max - axis.min
      const ratio = denominator <= 0 ? 0.5 : (numericValue - axis.min) / denominator
      const x = points.length === 1 ? padding.left + plotWidth / 2 : padding.left + (plotWidth / (points.length - 1)) * index
      const y = padding.top + plotHeight - ratio * plotHeight
      return {
        x,
        y,
        label: this.formatDateLabel(item.date)
      }
    })

    const areaGradient = ctx.createLinearGradient(0, padding.top, 0, padding.top + plotHeight)
    areaGradient.addColorStop(0, options.areaColors ? options.areaColors[0] : 'rgba(40,128,96,.22)')
    areaGradient.addColorStop(1, options.areaColors ? options.areaColors[1] : 'rgba(40,128,96,.02)')
    ctx.setFillStyle(areaGradient)
    ctx.beginPath()
    ctx.moveTo(pointPositions[0].x, height - padding.bottom)
    pointPositions.forEach((point) => ctx.lineTo(point.x, point.y))
    ctx.lineTo(pointPositions[pointPositions.length - 1].x, height - padding.bottom)
    ctx.closePath()
    ctx.fill()

    const lineGradient = ctx.createLinearGradient(padding.left, 0, width - padding.right, 0)
    lineGradient.addColorStop(0, options.lineColors ? options.lineColors[0] : '#288060')
    lineGradient.addColorStop(1, options.lineColors ? options.lineColors[1] : '#175744')
    ctx.setStrokeStyle(lineGradient)
    ctx.setLineWidth(3)
    ctx.beginPath()
    pointPositions.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x, point.y)
      else ctx.lineTo(point.x, point.y)
    })
    ctx.stroke()

    pointPositions.forEach((point) => {
      ctx.setFillStyle('#ffffff')
      ctx.beginPath()
      ctx.arc(point.x, point.y, 4.5, 0, Math.PI * 2)
      ctx.fill()
      ctx.setFillStyle(options.lineColors ? options.lineColors[1] : '#175744')
      ctx.beginPath()
      ctx.arc(point.x, point.y, 3, 0, Math.PI * 2)
      ctx.fill()
    })

    // 保留首末日期，并让相邻标签至少相距 32px，避免最后一个日期压在上一项上。
    const last = pointPositions.length - 1
    const stride = Math.max(1, Math.ceil(32 * last / plotWidth))
    const intervals = Math.min(6, Math.floor(last / stride))
    ctx.setFillStyle('#60766b')
    ctx.setTextAlign('center')
    for (let i = 0; i <= intervals; i += 1) {
      const point = pointPositions[intervals ? Math.round(i * last / intervals) : 0]
      ctx.fillText(point.label, point.x, height - 14)
    }

    ctx.draw()
  }
})
