const { getEnergyDay } = require('../../services/energy.js')
const { getToken } = require('../../core/session.js')
const { getTodayCheckin, submitTodayCheckin } = require('../../services/checkins.js')
const { getTrainingPlanHome } = require('../../services/training.js')
const { ROOT_ROUTES, consumePendingRootPage, openRootPage } = require('../../utils/root-nav.js')
const { today, dateLabel, chinaTime, meals, durationLabel } = require('../../utils/energy.js')
const { exerciseLabelMap } = require('../../utils/exercises.js')
const { nutrientText } = require('../../utils/nutrition.js')

function summaryState(response) {
  if (!response || !response.summary || response.success === false) throw new Error('未能读取运动记录')
  const summary = response.summary
  return {
    checkedIn: !!response.checked_in,
    statsError: false,
    stats: {
      count: summary.count,
      duration: summary.duration_minutes === 0 && summary.duration_seconds > 0 ? '<0.1' : summary.duration_minutes,
      score: summary.avg_score == null ? '—' : summary.avg_score
    }
  }
}

function trainingState(response, day) {
  if (!response || !Array.isArray(response.plans)) throw new Error('未能读取计划')
  const plans = response.plans.filter(item => item.plan_date === day)
  const pending = plans.filter(item => item.status === 'pending')
  const next = pending[0]
  const first = next && next.items && next.items[0]
  const exercise = first && exerciseLabelMap[first.exercise_type] ? first.exercise_type : ''
  return {
    plan: next ? {
      id: next.id, title: next.title, exercise,
      detail: (next.items || []).length + ' 个动作 · ' + durationLabel(next.total_duration_seconds),
      firstName: exerciseLabelMap[exercise] || ''
    } : null,
    plansDone: plans.length > 0 && !pending.length,
    remaining: pending.length
  }
}

function mealState(energy) {
  if (!energy || !Array.isArray(energy.meals)) throw new Error('未能读取饮食')
  const recorded = new Set(energy.meals.map(item => item.meal_type))
  return {
    energy: {
      intake: recorded.size ? energy.intake_kcal : null,
      nutrition: nutrientText(energy.meals),
      count: recorded.size, burn: energy.exercise_kcal,
      missingWeight: !!energy.missing_record_weight
    },
    mealList: meals.map(item => ({ ...item, recorded: recorded.has(item.key) }))
  }
}

const empty = {
  checkedIn: false, plan: null, remaining: 0, plansDone: false,
  stats: null, energy: null, mealList: meals
}

Page({
  data: {
    ...empty, date: '', greeting: '', loggedIn: false, checking: false, submitting: false,
    statsError: false, energyError: false, planError: false
  },

  onShow() {
    const pending = consumePendingRootPage()
    if (pending && pending !== ROOT_ROUTES.index) wx.navigateTo({ url: pending })
    return this.reload()
  },

  onPullDownRefresh() {
    this.reload().finally(() => wx.stopPullDownRefresh())
  },

  onUnload() { this.requestId = null },

  async reload() {
    const app = getApp()
    const token = getToken()
    const loggedIn = app.isLoggedIn()
    const day = today()
    const hour = chinaTime().getUTCHours()
    const hello = hour < 6 ? '你好' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好'
    const requestId = this.requestId = (this.requestId || 0) + 1
    const current = () => requestId === this.requestId && token === getToken()
    const greeting = user => user && user.username ? hello + '，' + user.username : hello + '，动起来吧'
    const reset = !loggedIn || this.token !== token || this.day !== day
    this.day = day
    this.token = token
    this.setData({
      ...(reset ? empty : {}),
      date: dateLabel(day), greeting: greeting(loggedIn && app.globalData.userInfo),
      loggedIn, checking: loggedIn, statsError: false, energyError: false, planError: false
    })
    if (!loggedIn) return
    const id = app.globalData.userId
    // Isolate the three requests so the remaining cards still work on a partial outage.
    const load = (promise, project, failure) => promise
      .then(data => { if (current()) this.setData(project(data)) })
      .catch(() => { if (current()) this.setData(failure) })
    await Promise.all([
      load(getTrainingPlanHome(id), data => trainingState(data, day),
        { plan: null, remaining: 0, plansDone: false, planError: true }),
      load(getEnergyDay(day), mealState, { energy: null, mealList: meals, energyError: true }),
      load(getTodayCheckin(id), data => ({ ...summaryState(data), greeting: greeting(data.user || app.globalData.userInfo) }),
        { stats: null, statsError: true }).finally(() => { if (current()) this.setData({ checking: false }) })
    ])
  },

  async handleCheckin() {
    if (!getApp().isLoggedIn()) return this.login()
    if (this.data.checking || this.data.submitting) return
    if (this.day !== today() || this.data.statsError) return this.reload()
    if (this.data.checkedIn) return wx.navigateTo({ url: '/pages/checkin-calendar/checkin-calendar' })
    const token = this.token
    this.setData({ submitting: true })
    try {
      const result = await submitTodayCheckin(getApp().globalData.userId)
      if (token !== getToken()) return
      this.setData(summaryState(result))
      wx.showToast({ title: result.message || '签到成功', icon: 'success' })
    } catch (error) {
      if (token === getToken()) wx.showToast({ title: error.message || '签到失败，请重试', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  },

  login(intent) {
    const query = typeof intent === 'string' ? '?returnTo=' + intent : ''
    wx.navigateTo({ url: '/pages/login/login' + query })
  },
  openPlans() {
    if (!getApp().isLoggedIn()) return this.login('plan')
    wx.navigateTo({ url: '/pages/training-plan/training-plan?tab=plans' })
  },
  openCoach() {
    if (!getApp().isLoggedIn()) return this.login('coach')
    wx.navigateTo({ url: '/pages/coach/coach' })
  },
  goToEnergy() { openRootPage(ROOT_ROUTES.energy) },
  addMeal(event) {
    const type = event.currentTarget.dataset.type
    if (!getApp().isLoggedIn()) return this.login(meals.some(item => item.key === type) ? type : 'meal')
    if (type && this.data.mealList.some(item => item.key === type && item.recorded)) return this.goToEnergy()
    const query = type ? '&type=' + type : ''
    wx.navigateTo({ url: '/pages/energy/meal?date=' + today() + query })
  },
  goToExercise() {
    if (this.data.plan && this.data.plan.exercise && this.token === getToken()) {
      getApp().globalData.currentExercise = this.data.plan.exercise
    }
    openRootPage(ROOT_ROUTES.exercise)
  },
  startToday() {
    const plan = this.data.plan
    if (!plan || !plan.id) return this.goToExercise()
    if (this.token !== getToken() || this.day !== today()) return this.reload()
    wx.navigateTo({ url: '/pages/follow/follow?id=' + plan.id })
  },
  goToHistory() {
    if (!getApp().isLoggedIn()) return this.login('history')
    wx.navigateTo({ url: '/pages/history/history' })
  },
  goToGuide() {
    wx.showModal({
      title: '使用指南',
      content: '在「我的计划」新建计划，点「连续跟练」。选 AI 跟练时，让全身入镜，等提示就位再开始。也可以不开相机，仅按组计时。\n\n切到后台会自动暂停。练完确认打卡后记录一场训练。已在「运动」练过的动作，可在计划里关联原记录。\n\n登录后可记饮食、体重和围度。VIP 可生成七天减脂计划和查看每周报告。隐私设置在「我的 → 隐私与数据」。',
      confirmColor: '#175744', showCancel: false
    })
  }
})
