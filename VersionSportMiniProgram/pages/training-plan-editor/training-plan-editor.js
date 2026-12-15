const { createTrainingPlan, createTrainingPlanTemplate, shareCoachTrainingPlan } = require('../../services/training.js')
const { exerciseOptions } = require('../../utils/exercises.js')

const EDITOR_DRAFT_KEY = 'trainingPlanEditorDraft'
const ACTIVE_TAB_KEY = 'trainingPlanActiveTab'
const SET_UNIT_TEXT = '\u7ec4'

const UI_TEXT = Object.freeze({
  loginTitle: '\u8bf7\u5148\u767b\u5f55',
  loginContent: '\u767b\u5f55\u540e\u5373\u53ef\u521b\u5efa\u8bad\u7ec3\u6a21\u677f\u548c\u6bcf\u65e5\u8ba1\u5212\u3002',
  batchLink: '\u6279\u91cf\u9009\u62e9\u52a8\u4f5c',
  titlePlaceholder: '\u7ed9\u8fd9\u6b21\u8bad\u7ec3\u8d77\u4e2a\u540d\u5b57',
  notePlaceholder: '\u8865\u5145\u8bad\u7ec3\u8bf4\u660e\uff08\u53ef\u9009\uff09',
  planDatePrefix: '\u8ba1\u5212\u65e5\u671f',
  actionFallback: '\u52a8\u4f5c',
  replaceAction: '\u66ff\u6362\u52a8\u4f5c',
  chooseAction: '\u9009\u62e9\u52a8\u4f5c',
  searchPlaceholder: '\u8bf7\u8f93\u5165\u52a8\u4f5c\u540d\u79f0\u641c\u7d22',
  emptyHint: '\u5148\u9009\u62e9\u52a8\u4f5c\uff0c\u518d\u8bbe\u7f6e\u6bcf\u7ec4\u8bad\u7ec3\u65f6\u957f',
  setPrefix: '\u7b2c',
  setSuffix: '\u7ec4',
  setLabel: '\u8bad\u7ec3\u65f6\u957f',
  timeUnit: '\u65f6:\u5206:\u79d2',
  addSet: '+ \u65b0\u589e\u4e00\u7ec4',
  addAction: '+ \u6dfb\u52a0\u52a8\u4f5c',
  sheetTitle: '\u9009\u62e9\u52a8\u4f5c',
  cancel: '\u53d6\u6d88',
  confirm: '\u786e\u5b9a',
  deleteAction: '\u5220\u9664\u52a8\u4f5c',
  headerTip: '\u8f93\u5165\u6846\u5185\u8f93\u5165\u52a8\u4f5c\u540d\u79f0\u53ef\u5feb\u901f\u5339\u914d\u52a8\u4f5c',
  templateSecondary: '\u5e03\u7f6e\u8ba1\u5212',
  planSecondary: '\u5b58\u6a21\u677f',
  coachSecondary: '\u4ec5\u4fdd\u5b58\u6a21\u677f',
  primaryAction: '\u5b8c\u6210',
  templateFooter: '\u5b8c\u6210\u540e\u4f1a\u4fdd\u5b58\u5230\u6211\u7684\u6a21\u677f\u3002',
  planFooter: '\u5b8c\u6210\u540e\u4f1a\u5e03\u7f6e\u5230\u6211\u7684\u8ba1\u5212\u5e76\u53ef\u7528\u4e8e\u6253\u5361\u3002',
  coachFooter: '\u5b8c\u6210\u540e\u4f1a\u4fdd\u5b58\u4e3a\u6a21\u677f\u5e76\u53d1\u5e03\u5230\u5bf9\u8bdd\u4e2d\uff0c\u540c\u6b65\u5230\u5b66\u5458\u7684\u6211\u7684\u8ba1\u5212\u3002',
  coachRoleDenied: '\u5f53\u524d\u8eab\u4efd\u65e0\u6cd5\u4e0b\u53d1\u8ba1\u5212',
  actionLimit: '\u52a8\u4f5c\u6570\u91cf\u5df2\u8fbe\u5230\u4e0a\u9650',
  validation: '\u8bf7\u81f3\u5c11\u6dfb\u52a0\u4e00\u4e2a\u52a8\u4f5c\u5e76\u8bbe\u7f6e\u65f6\u957f',
  missingStudent: '\u672a\u627e\u5230\u5b66\u5458',
  templateSaved: '\u6a21\u677f\u4fdd\u5b58\u6210\u529f',
  templateSaveFailed: '\u6a21\u677f\u4fdd\u5b58\u5931\u8d25',
  planCreated: '\u8ba1\u5212\u521b\u5efa\u6210\u529f',
  planCreateFailed: '\u8ba1\u5212\u521b\u5efa\u5931\u8d25',
  planShared: '\u8bad\u7ec3\u8ba1\u5212\u5df2\u53d1\u9001',
  planShareFailed: '\u53d1\u9001\u5931\u8d25'
})

const MODE_META = Object.freeze({
  template: {
    secondaryActionText: UI_TEXT.templateSecondary,
    primaryActionText: UI_TEXT.primaryAction,
    footerHint: UI_TEXT.templateFooter
  },
  plan: {
    secondaryActionText: UI_TEXT.planSecondary,
    primaryActionText: UI_TEXT.primaryAction,
    footerHint: UI_TEXT.planFooter
  },
  coach: {
    secondaryActionText: UI_TEXT.coachSecondary,
    primaryActionText: UI_TEXT.primaryAction,
    footerHint: UI_TEXT.coachFooter
  }
})

const exerciseMap = exerciseOptions.reduce((acc, item) => {
  acc[item.id] = item
  return acc
}, {})

const BATCH_TEMPLATES = [
  { name: '\u57fa\u7840\u4e09\u9879', exercises: ['squat', 'pushup', 'plank'] },
  { name: '\u71c3\u8102\u4e09\u9879', exercises: ['jumping_jack', 'lunge', 'plank'] },
  { name: '\u529b\u91cf\u4e09\u9879', exercises: ['squat', 'shoulder_press', 'bicep_curl'] }
]

function buildId(prefix = 'id') {
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
}

function pad(value) {
  return String(value).padStart(2, '0')
}

function todayString() {
  const target = new Date()
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`
}

function formatClock(seconds) {
  const total = Math.max(0, Number(seconds || 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const remainSeconds = Math.floor(total % 60)
  return `${pad(hours)}:${pad(minutes)}:${pad(remainSeconds)}`
}

function secondsFromPicker(value = []) {
  const [hourIndex = 0, minuteIndex = 0, secondIndex = 0] = value
  return Number(hourIndex || 0) * 3600 + Number(minuteIndex || 0) * 60 + Number(secondIndex || 0)
}

function pickerFromSeconds(seconds) {
  const total = Math.max(0, Number(seconds || 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const remainSeconds = Math.floor(total % 60)
  return [hours, minutes, remainSeconds]
}

function normalizeSet(planSet = {}) {
  const durationSeconds = Math.max(0, Number(planSet.duration_seconds || 0))
  return {
    id: planSet.id || buildId('set'),
    duration_seconds: durationSeconds,
    durationText: formatClock(durationSeconds)
  }
}

function decorateItem(item = {}) {
  const exerciseType = item.exercise_type || ''
  const exercise = exerciseMap[exerciseType] || null
  const sets = (Array.isArray(item.sets) && item.sets.length ? item.sets : [{ duration_seconds: 0 }]).map(normalizeSet)
  const totalDurationSeconds = sets.reduce((sum, planSet) => sum + Number(planSet.duration_seconds || 0), 0)

  return {
    id: item.id || buildId('item'),
    exercise_type: exerciseType,
    exercise_name: exercise ? exercise.name : (item.exercise_name || ''),
    image: exercise ? exercise.image : '',
    keyword: item.keyword || (exercise ? exercise.name : ''),
    sets,
    totalDurationSeconds,
    totalDurationText: formatClock(totalDurationSeconds),
    setCountText: `${sets.length}${SET_UNIT_TEXT}`
  }
}

function emptyItem() {
  return decorateItem({ sets: [{ duration_seconds: 0 }] })
}

Page({
  data: {
    ui: UI_TEXT,
    text: {
      loginTitle: UI_TEXT.loginTitle,
      loginContent: UI_TEXT.loginContent
    },
    mode: 'template',
    targetUserId: 0,
    currentUser: null,
    title: '',
    note: '',
    planDate: todayString(),
    items: [emptyItem(), emptyItem(), emptyItem()],
    headerTip: UI_TEXT.headerTip,
    secondaryActionText: MODE_META.template.secondaryActionText,
    primaryActionText: MODE_META.template.primaryActionText,
    footerHint: MODE_META.template.footerHint,
    pickerExercises: exerciseOptions,
    showExerciseSheet: false,
    activeItemIndex: -1,
    showDurationSheet: false,
    activeSetItemIndex: -1,
    activeSetIndex: -1,
    pickerHours: Array.from({ length: 24 }, (_, index) => pad(index)),
    pickerMinutes: Array.from({ length: 60 }, (_, index) => pad(index)),
    pickerSeconds: Array.from({ length: 60 }, (_, index) => pad(index)),
    timePickerValue: [0, 0, 0],
    showItemMenu: false,
    menuItemIndex: -1,
    sourceTemplateId: 0,
    submitting: false
  },

  async onLoad(options = {}) {
    const mode = String(options.mode || 'template').trim() || 'template'
    const draft = wx.getStorageSync(EDITOR_DRAFT_KEY) || null
    wx.removeStorageSync(EDITOR_DRAFT_KEY)

    this.setModeMeta(mode)
    this.setData({
      mode,
      targetUserId: Number(options.target_user_id || 0),
      title: draft && draft.title ? String(draft.title) : '',
      note: draft && draft.note ? String(draft.note) : '',
      planDate: draft && draft.plan_date ? String(draft.plan_date) : todayString(),
      items: draft && Array.isArray(draft.items) && draft.items.length ? draft.items.map(decorateItem) : [emptyItem(), emptyItem(), emptyItem()],
      sourceTemplateId: Number((draft && draft.template_id) || 0)
    })

    await this.bootstrapPage()
  },

  setModeMeta(mode) {
    const meta = MODE_META[mode] || MODE_META.template
    this.setData({
      secondaryActionText: meta.secondaryActionText,
      primaryActionText: meta.primaryActionText,
      footerHint: meta.footerHint
    })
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

    const user = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
    this.setData({ currentUser: user })

    if (this.data.mode === 'coach' && !['coach', 'admin'].includes((user && user.role) || 'normal')) {
      wx.showToast({ title: UI_TEXT.coachRoleDenied, icon: 'none' })
      setTimeout(() => wx.navigateBack(), 300)
    }
  },

  noop() {},

  refreshItems(items) {
    this.setData({ items: items.map(decorateItem) })
  },

  onTitleInput(e) {
    this.setData({ title: String(e.detail.value || '').slice(0, 40) })
  },

  onNoteInput(e) {
    this.setData({ note: String(e.detail.value || '').slice(0, 120) })
  },

  onPlanDateChange(e) {
    this.setData({ planDate: String(e.detail.value || todayString()) })
  },

  onKeywordInput(e) {
    const index = Number(e.currentTarget.dataset.index || 0)
    const keyword = String(e.detail.value || '').slice(0, 20)
    const items = this.data.items.slice()
    if (!items[index]) return

    items[index] = { ...items[index], keyword }

    const normalizedKeyword = keyword.trim().toLowerCase()
    if (normalizedKeyword) {
      const matched = exerciseOptions.find((item) => item.id.includes(normalizedKeyword) || item.name.toLowerCase().includes(normalizedKeyword))
      if (matched) {
        items[index] = decorateItem({
          ...items[index],
          exercise_type: matched.id,
          exercise_name: matched.name,
          image: matched.image,
          keyword
        })
      }
    }

    this.refreshItems(items)
  },

  openExerciseSheet(e) {
    this.setData({
      showExerciseSheet: true,
      activeItemIndex: Number(e.currentTarget.dataset.index || 0)
    })
  },

  closeExerciseSheet() {
    this.setData({ showExerciseSheet: false, activeItemIndex: -1 })
  },

  applyExercise(itemIndex, exerciseType) {
    const items = this.data.items.slice()
    const current = items[itemIndex]
    const target = exerciseMap[exerciseType]
    if (!current || !target) return

    items[itemIndex] = decorateItem({
      ...current,
      exercise_type: target.id,
      exercise_name: target.name,
      image: target.image,
      keyword: target.name,
      sets: current.sets
    })

    this.refreshItems(items)
  },

  chooseExercise(e) {
    const exerciseType = String(e.currentTarget.dataset.type || '').trim()
    if (!exerciseType) return
    this.applyExercise(this.data.activeItemIndex, exerciseType)
    this.closeExerciseSheet()
  },

  openBatchTemplate() {
    wx.showActionSheet({
      itemList: BATCH_TEMPLATES.map((item) => item.name),
      success: (res) => {
        const target = BATCH_TEMPLATES[res.tapIndex]
        if (!target) return

        const items = target.exercises.map((exerciseType) => decorateItem({
          exercise_type: exerciseType,
          exercise_name: exerciseMap[exerciseType].name,
          image: exerciseMap[exerciseType].image,
          keyword: exerciseMap[exerciseType].name,
          sets: [{ duration_seconds: 60 }]
        }))

        this.refreshItems(items)
      }
    })
  },

  addAction() {
    if (this.data.items.length >= 20) {
      wx.showToast({ title: UI_TEXT.actionLimit, icon: 'none' })
      return
    }
    this.refreshItems(this.data.items.concat([emptyItem()]))
  },

  openItemMenu(e) {
    this.setData({ showItemMenu: true, menuItemIndex: Number(e.currentTarget.dataset.index || 0) })
  },

  closeItemMenu() {
    this.setData({ showItemMenu: false, menuItemIndex: -1 })
  },

  deleteAction() {
    const items = this.data.items.slice()
    const index = this.data.menuItemIndex
    if (index < 0 || index >= items.length) {
      this.closeItemMenu()
      return
    }

    items.splice(index, 1)
    this.refreshItems(items.length ? items : [emptyItem()])
    this.closeItemMenu()
  },

  addSet(e) {
    const index = Number(e.currentTarget.dataset.index || 0)
    const items = this.data.items.slice()
    const current = items[index]
    if (!current) return

    const nextSets = current.sets.concat([{ duration_seconds: 0 }])
    items[index] = decorateItem({ ...current, sets: nextSets })
    this.refreshItems(items)
  },

  removeSet(e) {
    const itemIndex = Number(e.currentTarget.dataset.itemIndex || 0)
    const setIndex = Number(e.currentTarget.dataset.setIndex || 0)
    const items = this.data.items.slice()
    const current = items[itemIndex]
    if (!current) return

    const nextSets = current.sets.slice()
    if (nextSets.length === 1) {
      nextSets[0] = { ...nextSets[0], duration_seconds: 0 }
    } else {
      nextSets.splice(setIndex, 1)
    }

    items[itemIndex] = decorateItem({ ...current, sets: nextSets })
    this.refreshItems(items)
  },

  openDurationPicker(e) {
    const itemIndex = Number(e.currentTarget.dataset.itemIndex || 0)
    const setIndex = Number(e.currentTarget.dataset.setIndex || 0)
    const currentItem = this.data.items[itemIndex]
    const currentSet = currentItem && currentItem.sets ? currentItem.sets[setIndex] : null
    const durationSeconds = currentSet ? Number(currentSet.duration_seconds || 0) : 0

    this.setData({
      showDurationSheet: true,
      activeSetItemIndex: itemIndex,
      activeSetIndex: setIndex,
      timePickerValue: pickerFromSeconds(durationSeconds)
    })
  },

  closeDurationPicker() {
    this.setData({ showDurationSheet: false, activeSetItemIndex: -1, activeSetIndex: -1 })
  },

  onTimePickerChange(e) {
    this.setData({ timePickerValue: e.detail.value || [0, 0, 0] })
  },

  confirmDurationPicker() {
    const itemIndex = this.data.activeSetItemIndex
    const setIndex = this.data.activeSetIndex
    const items = this.data.items.slice()
    const currentItem = items[itemIndex]

    if (!currentItem || !currentItem.sets || !currentItem.sets[setIndex]) {
      this.closeDurationPicker()
      return
    }

    const nextSets = currentItem.sets.slice()
    nextSets[setIndex] = {
      ...nextSets[setIndex],
      duration_seconds: secondsFromPicker(this.data.timePickerValue)
    }

    items[itemIndex] = decorateItem({ ...currentItem, sets: nextSets })
    this.refreshItems(items)
    this.closeDurationPicker()
  },

  buildPayload() {
    const items = this.data.items
      .map((item) => ({
        exercise_type: item.exercise_type,
        note: '',
        sets: (item.sets || [])
          .map((planSet) => ({ duration_seconds: Number(planSet.duration_seconds || 0) }))
          .filter((planSet) => planSet.duration_seconds > 0)
      }))
      .filter((item) => item.exercise_type && item.sets.length)

    return {
      title: String(this.data.title || '').trim(),
      note: String(this.data.note || '').trim(),
      plan_date: this.data.planDate,
      items,
      template_id: this.data.sourceTemplateId || 0
    }
  },

  validatePayload(payload) {
    if (!payload.items.length) {
      wx.showToast({ title: UI_TEXT.validation, icon: 'none' })
      return false
    }
    return true
  },

  async saveTemplate() {
    if (this.data.submitting) return
    const payload = this.buildPayload()
    if (!this.validatePayload(payload)) return

    this.setData({ submitting: true })
    try {
      const response = await createTrainingPlanTemplate({
        user_id: Number(this.data.currentUser && this.data.currentUser.id),
        ...payload
      })
      wx.setStorageSync(ACTIVE_TAB_KEY, 'templates')
      wx.showToast({ title: response.message || UI_TEXT.templateSaved, icon: 'success' })
      setTimeout(() => this.navigateBackToList('templates'), 280)
    } catch (error) {
      wx.showToast({ title: error.message || UI_TEXT.templateSaveFailed, icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  },

  async savePlan() {
    if (this.data.submitting) return
    const payload = this.buildPayload()
    if (!this.validatePayload(payload)) return

    this.setData({ submitting: true })
    try {
      const response = await createTrainingPlan({
        user_id: Number(this.data.currentUser && this.data.currentUser.id),
        ...payload
      })
      wx.setStorageSync(ACTIVE_TAB_KEY, 'plans')
      wx.showToast({ title: response.message || UI_TEXT.planCreated, icon: 'success' })
      setTimeout(() => this.navigateBackToList('plans'), 280)
    } catch (error) {
      wx.showToast({ title: error.message || UI_TEXT.planCreateFailed, icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  },

  async sharePlan() {
    if (this.data.submitting) return
    const payload = this.buildPayload()
    if (!this.validatePayload(payload)) return
    if (!this.data.targetUserId) {
      wx.showToast({ title: UI_TEXT.missingStudent, icon: 'none' })
      return
    }

    this.setData({ submitting: true })
    try {
      const response = await shareCoachTrainingPlan({
        coach_id: Number(this.data.currentUser && this.data.currentUser.id),
        student_id: this.data.targetUserId,
        ...payload
      })
      wx.setStorageSync(ACTIVE_TAB_KEY, 'shared')
      wx.showToast({ title: response.message || UI_TEXT.planShared, icon: 'success' })
      setTimeout(() => this.navigateBackToList('shared'), 280)
    } catch (error) {
      wx.showToast({ title: error.message || UI_TEXT.planShareFailed, icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  },

  handleSecondaryAction() {
    if (this.data.mode === 'coach') {
      this.saveTemplate()
      return
    }
    if (this.data.mode === 'plan') {
      this.saveTemplate()
      return
    }
    this.savePlan()
  },

  handlePrimaryAction() {
    if (this.data.mode === 'coach') {
      this.coachPublishAndSave()
      return
    }
    if (this.data.mode === 'plan') {
      this.savePlan()
      return
    }
    this.saveTemplate()
  },

  async coachPublishAndSave() {
    if (this.data.submitting) return
    const payload = this.buildPayload()
    if (!this.validatePayload(payload)) return
    if (!this.data.targetUserId) {
      wx.showToast({ title: UI_TEXT.missingStudent, icon: 'none' })
      return
    }

    this.setData({ submitting: true })
    const userId = Number(this.data.currentUser && this.data.currentUser.id)
    try {
      await createTrainingPlanTemplate({ user_id: userId, ...payload })
      await shareCoachTrainingPlan({
        coach_id: userId,
        student_id: this.data.targetUserId,
        ...payload
      })
      wx.showToast({ title: '训练计划已发布并保存为模板', icon: 'success' })
      setTimeout(() => wx.navigateBack(), 300)
    } catch (error) {
      wx.showToast({ title: error.message || UI_TEXT.planShareFailed, icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  },

  navigateBackToList(targetTab) {
    wx.setStorageSync(ACTIVE_TAB_KEY, targetTab)
    if (getCurrentPages().length > 1) {
      wx.navigateBack()
      return
    }
    wx.redirectTo({ url: `/pages/training-plan/training-plan?tab=${targetTab}` })
  }
})