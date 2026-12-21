const foods = require('./foods.js')
const { meals, dateLabel } = require('./energy.js')
const { searchFoods } = require('./food-search.js')
const { hasReference, serving, copyNutrients, manualNutrients } = require('./nutrition.js')

const MAX_ITEMS = 30
const validWeight = value => /^\d{1,5}(\.\d{1,2})?$/.test(value) && Number(value) > 0
const validCalories = value => /^\d{1,5}(\.\d)?$/.test(value)

// 先将重量转成 0.01 克，按每条记录分别四舍五入到 0.1 千卡。
function estimate(food, grams) {
  return Math.round(food.kcalPer100g * Math.round(Number(grams) * 100) / 1000) / 10
}

function sumCalories(items) {
  return items.reduce((sum, item) => sum + Math.round(Number(item.calories) * 10), 0) / 10
}

function typeLabel(type) {
  const meal = meals.find(m => m.key === type)
  return meal ? meal.label : ''
}

function formFor(item) {
  let food = !item.manual && item.quantity && item.unit === '克' && foods.find(f =>
    f.name === item.food_name && estimate(f, item.quantity) === Number(item.calories))
  const saved = copyNutrients(item)
  // 同名同热量的手填数据、旧记录或不同版本食物库，一律保留已保存的克数。
  let reference = null
  if (food && hasReference(food)) {
    const expected = serving(food, item.quantity)
    if (Object.keys(saved).length && Object.keys(expected).some(field => expected[field] !== saved[field])) food = null
  }
  if (hasReference(food) && !Object.keys(saved).length) {
    reference = food
    food = { name: food.name, kcalPer100g: food.kcalPer100g, source: food.source }
  }
  return {
    food: food || null, reference, name: item.food_name, grams: item.quantity ? String(item.quantity) : '',
    unit: item.quantity ? item.unit || '' : '克', calories: String(item.calories), ...saved
  }
}

function previewCalories(form) {
  if (form.food) return validWeight(form.grams) ? String(estimate(form.food, form.grams)) : ''
  return validCalories(form.calories) ? form.calories : ''
}

// 手填的总热量不随重量变化。复用时保留原始数值和单位，不抄入旧记录的 ID、日期或餐次。
function toItem(form) {
  const name = form.name.trim()
  if (!name || [...name].length > 80) throw new Error('食物名称需为 1 至 80 个字')
  if ((form.food || form.grams !== '') && !validWeight(form.grams)) {
    throw new Error('食用量需大于 0，最多两位小数')
  }
  const total = previewCalories(form)
  if (!validCalories(total)) throw new Error('热量需为 0 到 99999.9 千卡，最多一位小数')
  const macros = { ...manualNutrients(form), ...serving(form.food, form.grams) }
  if (Object.values(macros).some(value => value > 9999.9)) throw new Error('单项营养素不能超过 9999.9 克')
  return {
    food_name: name, calories: Number(total), ...macros,
    quantity: form.grams ? Number(form.grams) : null, unit: form.grams ? form.unit : ''
  }
}

function copyItem(item) {
  return {
    food_name: item.food_name, calories: Number(item.calories), ...copyNutrients(item),
    quantity: item.quantity == null ? null : Number(item.quantity), unit: item.unit || ''
  }
}

// 同一餐中多次添加的同名食物只计一次常吃频率，保留最近一份的份量。
function historyView(groups, query) {
  const key = query.toLowerCase().replace(/\s+/g, '')
  const matches = new Set(key ? searchFoods(key).map(food => food.name) : [])
  const seen = new Map()
  const recent = []
  for (const group of groups) {
    // 接口按 id 升序返回同一餐的条目，后录入的份量覆盖先前的份量。
    const latest = new Map(group.items.map(item => [item.food_name, item]))
    let matched = false
    for (const [name, item] of latest) {
      if (key && !name.toLowerCase().replace(/\s+/g, '').includes(key) && !matches.has(name)) continue
      matched = true
      if (!seen.has(name)) seen.set(name, { ...copyItem(item), count: 0 })
      seen.get(name).count++
    }
    if (!matched) continue
    recent.push({
      key: group.date + '/' + group.meal_type,
      label: dateLabel(group.date, true) + ' · ' + typeLabel(group.meal_type),
      names: group.items.map(item => item.food_name).join('、'),
      total: sumCalories(group.items), count: group.items.length, truncated: !!group.truncated
    })
  }
  const frequent = [...seen.values()].sort((a, b) => b.count - a.count).slice(0, key ? 30 : 6)
  return { recent, frequent }
}

module.exports = {
  MAX_ITEMS, estimate, sumCalories, typeLabel, formFor, previewCalories, toItem, copyItem, historyView
}
