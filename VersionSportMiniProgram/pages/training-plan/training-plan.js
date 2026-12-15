const { completeTrainingPlan, getTrainingPlanHome, toggleTrainingPlanFavorite } = require('../../services/training.js')
const { exerciseLabelMap } = require('../../utils/exercises.js')

const EDITOR_DRAFT_KEY = 'trainingPlanEditorDraft'
const ACTIVE_TAB_KEY = 'trainingPlanActiveTab'
const VALID_TABS = ['templates', 'plans', 'favorites', 'shared']

function pad(value) {
  return String(value).padStart(2, '0')
}

function formatDuration(seconds) {
  const total = Math.max(0, Number(seconds || 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const remainSeconds = Math.floor(total % 60)
  if (hours > 0) return `${hours}小时${minutes}分`
  if (minutes > 0) return `${minutes}分钟${remainSeconds > 0 ? `${remainSeconds}秒` : ''}`
  return `${remainSeconds}秒`
}

function formatClock(seconds) {
  const total = Math.max(0, Number(seconds || 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const remainSeconds = Math.floor(total % 60)
  return `${pad(hours)}:${pad(minutes)}:${pad(remainSeconds)}`
}

function buildPreviewItems(plan = {}) {
  const sourceItems = Array.isArray(plan.preview_items) && plan.preview_items.length
    ? plan.preview_items
    : Array.isArray(plan.items)
      ? plan.items
      : []
  return sourceItems.slice(0, 3).map((item) => ({
    exerciseType: item.exercise_type || '',
    exerciseName: exerciseLabelMap[item.exercise_type] || item.exercise_name || item.exercise_type || '未知动作',
    setCount: Number(item.set_count || (Array.isArray(item.sets) ? item.sets.length : 0) || 0),
    durationText: formatDuration(item.total_duration_seconds || 0)
  }))
}

function decorateTemplate(template = {}, favoriteIds = new Set()) {
  const id = Number(template.id || 0)
  const totalDurationSeconds = Number(template.total_duration_seconds || 0)
  return {
    ...template,
    id,
    title: template.title || '未命名训练',
    note: template.note || '',
    itemCount: Number(template.item_count || (Array.isArray(template.items) ? template.items.length : 0) || 0),
    totalDurationSeconds,
    totalDurationText: formatClock(totalDurationSeconds),
    totalDurationLabel: formatDuration(totalDurationSeconds),
    previewItems: buildPreviewItems(template),
    isFavorite: favoriteIds.has(id)
  }
}

function decoratePlan(plan = {}, userRole = 'normal', currentUserId = 0) {
  const totalDurationSeconds = Number(plan.total_duration_seconds || 0)
  const isCompleted = plan.status === 'completed'
  const isCoachAssigned = plan.source_type === 'coach'
  const ownerHint = userRole === 'coach' || userRole === 'admin'
    ? (plan.student_name ? `学员：${plan.student_name}` : '')
    : (plan.coach_name ? `教练：${plan.coach_name}` : '')
  let rewardHint = ''
  if (isCoachAssigned && Number(plan.reward_coins || 0) > 0) {
    rewardHint = plan.reward_granted || isCompleted
      ? `已获得 ${plan.reward_coins} 金币`
      : `完成可得 ${plan.reward_coins} 金币`
  }
  return {
    ...plan,
    id: Number(plan.id || 0),
    title: plan.title || '未命名训练',
    note: plan.note || '',
    itemCount: Number(plan.item_count || (Array.isArray(plan.items) ? plan.items.length : 0) || 0),
    totalDurationSeconds,
    totalDurationText: formatClock(totalDurationSeconds),
    totalDurationLabel: formatDuration(totalDurationSeconds),
    previewItems: buildPreviewItems(plan),
    ownerHint,
    rewardHint,
    isCompleted,
    statusText: isCompleted ? '已完成' : '待完成',
    statusClass: isCompleted ? 'status-completed' : 'status-pending',
    canComplete: !isCompleted && Number(plan.user_id || 0) === Number(currentUserId || 0),
    secondaryActionText: isCompleted ? '复制计划' : '完成打卡'
  }
}

Page({
  data: {
    text: {
      loading: '正在加载训练计划...',
      loginTitle: '请先登录',
      loginContent: '登录后即可创建每日训练计划并接收教练下发的训练安排。',
      emptyTemplates: '还没有训练模板，先创建一个吧。',
      emptyPlans: '还没有今日计划，去安排一次训练吧。',
      emptyFavorites: '你还没有收藏任何模板。',
      emptyShared: '这里会显示教练下发或你分享出的训练计划。'
    },
    loading: false,
    currentUser: null,
    userRole: 'normal',
    activeTab: 'templates',
    bottomActionText: '创建模板',
    templates: [],
    plans: [],
    favoriteTemplates: [],
    sharedPlans: [],
    overview: {
      template_count: 0,
      pending_count: 0,
      today_pending_count: 0,
      coach_pending_count: 0,
      shared_count: 0,
      favorite_count: 0
    }
  },

  onLoad(options = {}) {
    const initialTab = VALID_TABS.includes(options.tab) ? options.tab : 'templates'
    this.setData({ activeTab: initialTab })
    this.updateBottomActionText(initialTab)
  },

  onShow() {
    this.bootstrapPage()
  },

  updateBottomActionText(activeTab = this.data.activeTab) {
    let bottomActionText = '创建模板'
    if (activeTab === 'plans') bottomActionText = '新建计划'
    else if (activeTab === 'shared') bottomActionText = '创建模板'
    this.setData({ bottomActionText })
  },

  async bootstrapPage() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      wx.showModal({
        title: this.data.text.loginTitle,
        content: this.data.text.loginContent,
        showCancel: false,
        success: () => wx.redirectTo({ url: '/pages/login/login' })
      })
      return
    }

    const pendingTab = String(wx.getStorageSync(ACTIVE_TAB_KEY) || '').trim()
    if (VALID_TABS.includes(pendingTab)) {
      wx.removeStorageSync(ACTIVE_TAB_KEY)
      this.setData({ activeTab: pendingTab })
      this.updateBottomActionText(pendingTab)
    }

    try {
      const user = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
      this.setData({ currentUser: user, userRole: (user && user.role) || 'normal' })
      await this.loadPlanHome()
    } catch (error) {
      wx.showToast({ title: error.message || '加载失败', icon: 'none' })
    }
  },

  async loadPlanHome() {
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!userId) return

    this.setData({ loading: true })
    try {
      const response = await getTrainingPlanHome(userId)
      const favoriteIds = new Set((response.favorite_templates || []).map((item) => Number(item.id || 0)))
      this.setData({
        overview: response.overview || this.data.overview,
        templates: (response.templates || []).map((item) => decorateTemplate(item, favoriteIds)),
        plans: (response.plans || []).map((item) => decoratePlan(item, this.data.userRole, Number(this.data.currentUser && this.data.currentUser.id))),
        favoriteTemplates: (response.favorite_templates || []).map((item) => decorateTemplate(item, favoriteIds)),
        sharedPlans: (response.shared_plans || []).map((item) => decoratePlan(item, this.data.userRole, Number(this.data.currentUser && this.data.currentUser.id)))
      })
    } catch (error) {
      wx.showToast({ title: error.message || '加载失败', icon: 'none' })
    } finally {
      this.setData({ loading: false })
    }
  },

  switchTab(e) {
    const activeTab = String(e.currentTarget.dataset.tab || '').trim()
    if (!VALID_TABS.includes(activeTab) || activeTab === this.data.activeTab) return
    this.setData({ activeTab })
    this.updateBottomActionText(activeTab)
  },

  openEditor(mode, draft = {}, extraQuery = '') {
    wx.setStorageSync(EDITOR_DRAFT_KEY, draft)
    wx.navigateTo({ url: `/pages/training-plan-editor/training-plan-editor?mode=${mode}${extraQuery}` })
  },

  handleBottomAction() {
    if (this.data.activeTab === 'plans') {
      this.openEditor('plan')
      return
    }
    this.openEditor('template')
  },

  useTemplate(e) {
    const templateId = Number(e.currentTarget.dataset.templateId || 0)
    const template = this.data.templates.find((item) => item.id === templateId)
      || this.data.favoriteTemplates.find((item) => item.id === templateId)
    if (!template) return
    this.openEditor('plan', {
      title: template.title,
      note: template.note,
      items: template.items,
      template_id: template.id
    })
  },

  copyPlan(e) {
    const planId = Number(e.currentTarget.dataset.planId || 0)
    const sourcePlan = this.data.plans.find((item) => item.id === planId)
      || this.data.sharedPlans.find((item) => item.id === planId)
    if (!sourcePlan) return
    this.openEditor('plan', {
      title: sourcePlan.title,
      note: sourcePlan.note,
      items: sourcePlan.items,
      template_id: sourcePlan.template_id || 0
    })
  },

  async toggleFavorite(e) {
    const templateId = Number(e.currentTarget.dataset.templateId || 0)
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!templateId || !userId) return
    try {
      const response = await toggleTrainingPlanFavorite({ user_id: userId, template_id: templateId })
      wx.showToast({ title: response.message || '操作成功', icon: 'none' })
      await this.loadPlanHome()
    } catch (error) {
      wx.showToast({ title: error.message || '操作失败', icon: 'none' })
    }
  },

  async completePlan(e) {
    const planId = Number(e.currentTarget.dataset.planId || 0)
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    if (!planId || !userId) return

    wx.showModal({
      title: '训练完成打卡',
      content: '确认本次计划已经完成并立即打卡吗？完成后训练时长会计入总时长。',
      success: async (res) => {
        if (!res.confirm) return
        try {
          const response = await completeTrainingPlan({ user_id: userId, plan_id: planId })
          wx.showToast({ title: response.message || '打卡成功', icon: 'success' })
          const app = getApp()
          if (app.loadUserProfile) {
            try { await app.loadUserProfile(true) } catch (loadError) {}
          }
          await this.loadPlanHome()
        } catch (error) {
          wx.showToast({ title: error.message || '打卡失败', icon: 'none' })
        }
      }
    })
  },

  getCurrentTabList() {
    const activeTab = this.data.activeTab
    if (activeTab === 'plans') return this.data.plans
    if (activeTab === 'favorites') return this.data.favoriteTemplates
    if (activeTab === 'shared') return this.data.sharedPlans
    return this.data.templates
  },

  getEmptyText() {
    const activeTab = this.data.activeTab
    if (activeTab === 'plans') return this.data.text.emptyPlans
    if (activeTab === 'favorites') return this.data.text.emptyFavorites
    if (activeTab === 'shared') return this.data.text.emptyShared
    return this.data.text.emptyTemplates
  }
})

