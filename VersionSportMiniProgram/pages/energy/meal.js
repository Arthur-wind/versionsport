const { addMeal, deleteMeal, getEnergyDay, updateMeal } = require('../../services/energy.js')
const { getToken: getSessionToken } = require('../../core/session.js')
const foods = require('../../utils/foods.js')
const { meals, today, dateLabel, chinaTime } = require('../../utils/energy.js')

function estimate(food, grams) {
  // 用整数（0.01 克）换算，最后一步四舍五入至 0.1 千卡。
  return Math.round(food.kcalPer100g * Math.round(Number(grams) * 100) / 1000) / 10
}

const validWeight = value => /^\d{1,5}(\.\d{1,2})?$/.test(value) && Number(value) > 0
const validCalories = value => /^\d{1,5}(\.\d)?$/.test(value)

Page({
  data: {
    date: '', label: '', id: null, meals, foods,
    type: 'breakfast', selected: null, manual: false,
    grams: '', name: '', calories: '', total: '', busy: false, loading: false, error: ''
  },

  onLoad(options) {
    this.token = getSessionToken()
    if (!this.token) return wx.redirectTo({ url: '/pages/login/login' })
    const date = options.date || today()
    const id = Number(options.id) || null
    const hour = chinaTime().getUTCHours()
    const type = options.type || (hour < 10 ? 'breakfast' : hour < 15 ? 'lunch' : hour < 21 ? 'dinner' : 'snack')
    this.recordKey = 'food_' + Date.now() + '_' + Math.random().toString(36).slice(2)
    this.setData({ id, date, label: dateLabel(date, true), type })
    if (id) {
      wx.setNavigationBarTitle({ title: '编辑饮食' })
      return this.loadEntry()
    }
  },

  onUnload() { this.token = null },

  async loadEntry() {
    this.setData({ loading: true, error: '' })
    try {
      const result = await getEnergyDay(this.data.date)
      if (!this.token || this.token !== getSessionToken()) return
      const item = result.meals.find(meal => meal.id === this.data.id)
      if (!item) throw new Error('这条饮食已删除，请返回刷新')
      const selected = foods.find(food => food.name === item.food_name &&
        item.unit === '克' && item.quantity && estimate(food, item.quantity) === item.calories)
      this.setData({
        type: item.meal_type, selected: selected || null, manual: !selected,
        name: item.food_name, grams: item.quantity ? String(item.quantity) : '',
        calories: String(item.calories), total: String(item.calories)
      })
    } catch (error) {
      if (this.token) this.setData({ error: error.message || '无法读取记录' })
    } finally {
      if (this.token) this.setData({ loading: false })
    }
  },

  chooseType(event) {
    this.setData({ type: event.currentTarget.dataset.type })
  },

  chooseMode(event) {
    const manual = event.currentTarget.dataset.mode === 'manual'
    if (this.data.manual === manual) return
    this.setData({ manual })
    this.calculate()
  },

  chooseFood(event) {
    const selected = foods[Number(event.currentTarget.dataset.index)]
    this.setData({ selected, grams: this.data.grams || '100' })
    this.calculate()
  },

  onFieldInput(event) {
    const field = event.currentTarget.dataset.field
    this.setData({ [field]: event.detail.value })
    if (field !== 'name') this.calculate()
  },

  calculate() {
    const { manual, calories, grams, selected } = this.data
    let total = ''
    if (manual && validCalories(calories)) total = calories
    if (!manual && selected && validWeight(grams)) total = String(estimate(selected, grams))
    this.setData({ total })
  },

  showError(title) {
    wx.showToast({ title, icon: 'none' })
  },

  save() {
    const { manual, type, grams, name, total, selected, date, id } = this.data
    if (!manual && !selected) return this.showError('请先选择食物')
    const foodName = manual ? name.trim() : selected.name
    if (!foodName) return this.showError('请填写食物名称')
    if ((!manual || grams !== '') && !validWeight(grams)) return this.showError('克数需大于 0，最多两位小数')
    if (!validCalories(total)) return this.showError('热量需为 0 到 99999.9 千卡，最多一位小数')
    const meal = {
      date, meal_type: type, food_name: foodName, calories: Number(total),
      quantity: grams ? Number(grams) : null, unit: grams ? '克' : ''
    }
    return this.submit(() => id ? updateMeal(id, meal) : addMeal({ ...meal, client_record_key: this.recordKey }))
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

  async submit(action) {
    if (this.data.busy || !this.token || this.token !== getSessionToken()) return
    this.setData({ busy: true })
    try {
      await action()
      if (this.token && this.token === getSessionToken()) {
        wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/energy/energy' }) })
      }
    } catch (error) {
      if (!this.token || this.token !== getSessionToken()) return
      this.setData({ busy: false })
      this.showError(error.message || '保存失败，请重试')
    }
  }
})
