const { addMeal, addMealBatch, deleteMeal, getEnergyDay, getRecentMeals, updateMeal } = require('../../services/energy.js')
const { getToken } = require('../../core/session.js')
const { meals, today, dateLabel, chinaTime } = require('../../utils/energy.js')
const { categories, searchFoods } = require('../../utils/food-search.js')
const { nutrients, hasReference, serving, nutrientText } = require('../../utils/nutrition.js')
const {
  MAX_ITEMS, sumCalories, typeLabel, formFor, previewCalories, toItem, copyItem, historyView
} = require('../../utils/meal-draft.js')

function defaultType() {
  const hour = chinaTime().getUTCHours()
  return hour < 10 ? 'breakfast' : hour < 15 ? 'lunch' : hour < 21 ? 'dinner' : 'snack'
}

function toast(title) {
  wx.showToast({ title, icon: 'none' })
}

function preview(form) {
  const estimate = previewCalories(form)
  const auto = hasReference(form.food)
  const values = auto && estimate !== '' ? serving(form.food, form.grams) : {}
  return {
    form, estimate, auto,
    canFill: !!form.reference && nutrients.every(({ key }) => form[key + '_g'] == null || form[key + '_g'] === ''),
    hasManual: !auto || nutrients.some(({ key }) => !Number.isFinite(form.food[key + 'Per100g'])),
    macros: nutrients.map(({ key, label }) => {
      const field = key + '_g'
      const calculated = auto && Number.isFinite(form.food[key + 'Per100g'])
      const value = calculated ? values[field] : form[field]
      return { field, label, calculated, value: value == null ? '' : String(value) }
    })
  }
}

function verifyNutrition(sent, saved) {
  if (sent.some((item, i) => nutrients.some(({ key }) => {
    const field = key + '_g'
    const value = saved[i] && saved[i][field]
    return item[field] == null ? value != null : value == null || Number(value) !== item[field]
  }))) {
    return new Promise(resolve => wx.showModal({
      title: '请核对营养记录',
      content: '服务器已保存饮食，但返回的营养素与提交值不一致。请检查后端版本，勿重复添加。',
      showCancel: false, complete: resolve
    }))
  }
}

Page({
  data: {
    date: '', label: '', id: null, meals, type: '', mealLabel: '',
    loading: false, busy: false, error: '', uncertain: false, conflict: false,
    query: '', categories, category: '全部', foods: searchFoods(), recentMode: false,
    recentLoading: false, recentError: '', recent: [], frequent: [],
    draft: [], inDraft: {}, total: 0, reviewing: false, form: null, editing: -1, estimate: '',
    portions: [50, 100, 150, 200, 250], auto: false, macros: [], draftNutrition: ''
  },

  onLoad(options = {}) {
    this.token = getToken()
    if (!this.token) return wx.redirectTo({ url: '/pages/login/login' })
    const date = options.date || today()
    const id = Number(options.id) || null
    const type = typeLabel(options.type) ? options.type : defaultType()
    this.recordKey = 'food_' + Date.now() + '_' + Math.random().toString(36).slice(2)
    this.lineId = 0
    const recentMode = !id && options.mode === 'recent'
    this.setData({ id, date, label: dateLabel(date, true), type, mealLabel: typeLabel(type), recentMode })
    if (id) {
      wx.setNavigationBarTitle({ title: '编辑饮食' })
      return this.loadEntry()
    }
    if (recentMode) return this.loadRecent()
  },

  active() {
    return !!this.token && this.token === getToken()
  },

  onShow() {
    if (this.token && !this.active()) {
      this.guardDraft(false)
      this.onUnload()
      this.setData({ draft: [], inDraft: {}, total: 0, form: null, macros: [], draftNutrition: '',
        recent: [], frequent: [], query: '', error: '账号已切换，请返回' })
      wx.reLaunch({ url: '/pages/energy/energy' })
    }
  },

  onUnload() {
    this.token = null
    this.history = null
    this.original = null
    this.pending = null
  },

  async loadEntry() {
    if (this.data.loading || !this.active()) return
    this.setData({ loading: true, error: '' })
    try {
      const result = await getEnergyDay(this.data.date)
      if (!this.active()) return
      const item = result.meals.find(meal => meal.id === this.data.id)
      if (!item) throw new Error('这条饮食已删除，请返回刷新')
      this.original = item
      this.setData({ type: item.meal_type, mealLabel: typeLabel(item.meal_type) })
      this.showForm(formFor(item))
    } catch (error) {
      if (this.active()) this.setData({ error: error.message || '无法读取记录' })
    } finally {
      if (this.active()) this.setData({ loading: false })
    }
  },

  async loadRecent() {
    if (this.data.recentLoading || !this.active()) return
    this.setData({ recentLoading: true, recentError: '' })
    try {
      const result = await getRecentMeals()
      if (!this.active()) return
      if (!Array.isArray(result.groups)) throw new Error('暂时无法读取餐食')
      this.history = result.groups
      this.setData(historyView(this.history, this.data.query))
    } catch (error) {
      if (this.active()) this.setData({ recentError: error.message || '暂时无法读取餐食' })
    } finally {
      if (this.active()) this.setData({ recentLoading: false })
    }
  },

  chooseType(event) {
    const type = event.currentTarget.dataset.type
    if (!this.data.busy && !this.data.uncertain && typeLabel(type)) {
      this.setData({ type, mealLabel: typeLabel(type) })
    }
  },

  switchMode(event) {
    const recentMode = event.currentTarget.dataset.mode === 'recent'
    if (recentMode === this.data.recentMode) return
    this.setData({ recentMode })
    this.filter('', '全部')
    if (recentMode && !this.history) return this.loadRecent()
  },

  filter(query, category) {
    const results = this.data.recentMode ? historyView(this.history || [], query) : { foods: searchFoods(query, category) }
    this.setData({ query, category, ...results })
  },

  onSearch(event) { this.filter(event.detail.value, this.data.category) },
  clearSearch() { this.filter('', this.data.category) },
  chooseCategory(event) { this.filter(this.data.query, event.currentTarget.dataset.category) },

  chooseFood(event) {
    const food = this.data.foods[event.currentTarget.dataset.index]
    if (!food) return
    this.showForm({ food, name: food.name, unit: '克', grams: '100', calories: '' })
  },

  manual() {
    this.showForm({ food: null, name: this.data.query.trim(), unit: '克', grams: '', calories: '' })
  },

  chooseFrequent(event) {
    const item = this.data.frequent[event.currentTarget.dataset.index]
    if (item) this.showForm(formFor(item))
  },

  quickAdd(event) {
    const { busy, uncertain, id, draft, frequent, inDraft } = this.data
    const item = frequent[event.currentTarget.dataset.index]
    if (busy || uncertain || id || !item || !this.active()) return
    if (inDraft['food:' + item.food_name]) return this.openDraft()
    if (draft.length >= MAX_ITEMS) return toast('一次最多保存 ' + MAX_ITEMS + ' 项')
    this.setDraft([...draft, copyItem(item)], false)
  },

  reuseMeal(event) {
    if (this.data.busy || this.data.uncertain || this.data.id || this.data.reviewing || !this.active()) return
    const { key } = event.currentTarget.dataset
    const group = (this.history || []).find(g => g.date + '/' + g.meal_type === key)
    if (!group || !group.items.length) return
    const next = this.data.draft.concat(group.items.map(copyItem))
    if (next.length > MAX_ITEMS) return toast('一次最多保存 ' + MAX_ITEMS + ' 项，请先保存当前清单')
    this.setDraft(next, true)
  },

  showForm(form, editing = -1) {
    this.setData({ ...preview(form), editing, reviewing: false })
  },

  customize() {
    const { form, estimate, busy } = this.data
    if (busy || !form || !form.food || !estimate) return
    this.setData(preview({ ...form, ...serving(form.food, form.grams), food: null, calories: estimate }))
  },

  fillReference() {
    const { form, busy } = this.data
    if (busy || !form || !this.data.canFill) return
    this.setData(preview({ ...form, food: form.reference, reference: null }))
  },

  closeForm() {
    if (this.data.busy) return
    this.setData({ form: null, editing: -1, reviewing: this.data.editing >= 0 })
  },

  restoreEntry() { this.showForm(formFor(this.original)) },

  changeField(event) {
    const field = event.currentTarget.dataset.field
    if (!this.data.form || this.data.busy || (!['name', 'grams', 'calories'].includes(field) &&
        !nutrients.some(({ key }) => key + '_g' === field))) return
    const form = { ...this.data.form, [field]: event.detail.value }
    this.setData(preview(form))
  },

  choosePortion(event) {
    const form = { ...this.data.form, grams: String(event.currentTarget.dataset.grams) }
    this.setData(preview(form))
  },

  guardDraft(enabled) {
    if (!wx.enableAlertBeforeUnload || !wx.disableAlertBeforeUnload) return
    if (enabled) wx.enableAlertBeforeUnload({ message: '本餐清单还未保存，离开会丢失已选食物。' })
    else wx.disableAlertBeforeUnload({})
  },

  setDraft(draft, reviewing) {
    if (this.data.uncertain || this.data.busy) return
    if (!!draft.length !== !!this.data.draft.length) this.guardDraft(!!draft.length)
    const inDraft = {}
    for (const item of draft) inDraft['food:' + item.food_name] = true
    this.setData({
      draft: draft.map(item => item.lineId ? item : { ...item, lineId: ++this.lineId }),
      draftNutrition: nutrientText(draft), inDraft, total: sumCalories(draft),
      reviewing: !!(reviewing && draft.length), form: null, editing: -1
    })
  },

  confirmItem(event) {
    const { busy, form, draft, editing, id } = this.data
    if (busy || !form || !this.active()) return
    let item
    try {
      item = toItem(form)
    } catch (error) {
      return toast(error.message)
    }
    if (id) return this.submit(async () => {
      const result = await updateMeal(id, {
        date: this.data.date, meal_type: this.data.type, protein_g: null, carbs_g: null, fat_g: null, ...item
      })
      if (!result || !result.success || !result.meal) throw new Error('未收到完整的保存结果')
      if (this.active()) await verifyNutrition([item], [result.meal])
    })
    if (editing < 0 && draft.length >= MAX_ITEMS) return toast('一次最多保存 ' + MAX_ITEMS + ' 项')
    const next = draft.slice()
    const line = { ...item, manual: !form.food }
    if (editing < 0) next.push(line)
    else next[editing] = { ...line, lineId: draft[editing].lineId }
    this.setDraft(next, editing >= 0)
    if (event.currentTarget.dataset.save) return this.save()
    if (editing < 0 && this.data.query) this.clearSearch()
  },

  openDraft() {
    if (!this.data.draft.length || this.data.busy) return
    this.setData({ reviewing: true })
  },
  closeDraft() { this.setData({ reviewing: false }) },

  editDraft(event) {
    const index = Number(event.currentTarget.dataset.index)
    if (!this.data.busy && this.data.draft[index]) this.showForm(formFor(this.data.draft[index]), index)
  },

  removeDraft(event) {
    if (this.data.busy) return
    const index = Number(event.currentTarget.dataset.index)
    this.setDraft(this.data.draft.filter((_, i) => i !== index), true)
  },

  save() {
    const { date, type, draft, id, busy } = this.data
    if (busy || id || this.data.conflict || !draft.length || !this.active()) return
    if (this.pending) return this.submit(this.pending)
    const base = { date, meal_type: type, client_record_key: this.recordKey }
    const items = draft.map(copyItem)
    return this.submit(async () => {
      const result = items.length === 1
        ? await addMeal({ ...base, ...items[0] })
        : await addMealBatch({ ...base, items })
      const saved = items.length === 1 ? result && result.meal
        : result && Array.isArray(result.meals) && result.meals.length === items.length
      if (!saved || !result.success) throw new Error('未收到完整的保存结果')
      if (this.active()) await verifyNutrition(items, items.length === 1 ? [result.meal] : result.meals)
    })
  },

  remove() {
    if (this.data.busy || !this.data.id) return
    wx.showModal({
      title: '删除这条饮食？', content: '删除后会重新统计当天的摄入热量。',
      confirmText: '删除', confirmColor: '#bf4725',
      success: result => {
        if (result.confirm) this.submit(() => deleteMeal(this.data.id))
      }
    })
  },

  back() {
    if (this.data.draft.length) this.guardDraft(false)
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/energy/energy' }) })
  },

  async submit(action) {
    if (this.data.busy || !this.active()) return
    this.setData({ busy: true })
    try {
      await action()
      if (this.active()) this.back()
    } catch (error) {
      if (!this.active()) return
      // 响应丢失时，新建请求可能已经提交，保留原清单和请求键重试，避免改成另一批重复入账。
      const conflict = !this.data.id && error.statusCode === 409
      const uncertain = !this.data.id && (this.data.uncertain || error.statusCode >= 500 ||
        conflict || /^NETWORK_/.test(error.code || '') || (!error.statusCode && !error.code))
      this.pending = uncertain && !conflict ? action : null
      this.setData({ busy: false, uncertain, conflict })
      if (!uncertain) toast(error.message || '保存失败，请重试')
    }
  }
})
