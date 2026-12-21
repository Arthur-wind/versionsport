const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')
const { calls } = installWxStub()
const { captured } = installMiniProgramRuntime()
const session = require('../core/session.js')
const { shiftDay } = require('../utils/energy.js')
const { serving, summaryFor, weekView, nutrientRows } = require('../utils/nutrition.js')
const { formFor, toItem, copyItem } = require('../utils/meal-draft.js')
const { searchFoods } = require('../utils/food-search.js')
require('../utils/config.js').debugNetwork = false
require('../pages/energy/energy.js')
require('../pages/energy/meal.js')

const date = '2026-01-03'
const rice = { food_name: '米饭', calories: 116, quantity: 100, unit: '克' }
const meal = { ...rice, protein_g: 2.6, carbs_g: 25.9, fat_g: 0.3 }
const tap = (dataset = {}) => ({ currentTarget: { dataset } })
const input = (field, value) => editor.changeField({ ...tap({ field }), detail: { value } })
const req = () => calls.requests.at(-1)
const reply = (data, statusCode = 200, request = req()) => request.success({ data, statusCode })
const page = def => ({ ...def, data: structuredClone(def.data), setData(patch) { Object.assign(this.data, patch) } })
const day = { date, meals: [{ ...meal, id: 3, meal_type: 'lunch' }], exercises: [], intake_kcal: 116 }
const days = [[], [meal], [rice], [{ protein_g: 0 }], [{ protein_g: 0 }, rice], [], [meal]]
  .map((items, i) => ({
    date: shiftDay(date, i - 6), intake_kcal: items.length ? 116 : null, nutrition: summaryFor(items)
  }))
let diary, editor
beforeEach(() => {
  for (const entries of Object.values(calls)) entries.length = 0
  session.set({ id: 1 }, { token: 'user-one' })
  diary = page(captured.pages[0])
  editor = page(captured.pages[1])
})

test('按份独立舍入，0 不丢失，未知不填零，手动输入校验精度和范围', () => {
  assert.deepEqual(serving(searchFoods('米饭')[0], '150'), { protein_g: 3.9, carbs_g: 38.9, fat_g: 0.5 })
  assert.deepEqual(serving(searchFoods('鸡蛋')[0], '50.00'), { protein_g: 6.3, carbs_g: 0.6, fat_g: 5.3 })
  assert.deepEqual(serving(searchFoods('鸡胸肉')[0], '100'), { protein_g: 31, carbs_g: 0, fat_g: 3.6 })
  const partial = { kcalPer100g: 24, proteinPer100g: 1.9, carbsPer100g: null, fatPer100g: null }
  assert.deepEqual(serving(partial, 100), { protein_g: 1.9 })
  assert.equal(toItem({ food: partial, grams: '100', unit: '克', name: '菜', carbs_g: '0' }).carbs_g, 0)
  assert.deepEqual(copyItem({ ...rice, protein_g: '0.0', fat_g: null }), { ...rice, protein_g: 0 })
  const manual = { ...formFor({ ...meal, protein_g: 7.8 }), grams: '250' }
  assert.equal(manual.food, null)
  assert.equal(toItem(manual).protein_g, 7.8)
  for (const value of ['-0.1', '1.23', '1e3', '10000']) assert.throws(() => toItem({ ...manual, fat_g: value }))
})

test('旧饮食不自动回填，手填后禁止按库覆盖，主动补全后可随份量换算', async () => {
  const work = editor.onLoad({ date, id: '3' })
  reply({ ...day, meals: [{ ...rice, id: 3, meal_type: 'lunch' }] })
  await work
  assert.deepEqual(toItem(editor.data.form), rice)
  assert.equal(editor.data.canFill, true)
  input('protein_g', '4.2')
  editor.fillReference()
  assert.equal(toItem(editor.data.form).protein_g, 4.2)
  input('protein_g', '')
  editor.fillReference()
  input('grams', '150')
  assert.deepEqual(editor.data.macros.map(m => m.value), ['3.9', '38.9', '0.5'])
  editor.customize()
  input('grams', '200')
  input('fat_g', '')
  const save = editor.confirmItem(tap())
  assert.equal(req().method, 'PUT')
  assert.equal(req().data.protein_g, 3.9)
  assert.equal(req().data.calories, 174)
  assert.equal(req().data.fat_g, null)
  reply({ success: true, meal: { ...req().data, fat_g: 0.5 } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.navigations.length, 0)
  assert.match(calls.modals.at(-1).title, /核对/)
  calls.modals.at(-1).complete()
  await save
  assert.equal(calls.navigations.length, 1)
})

test('复用整餐保留历史营养值，改库内食物重量后以新份量提交批量接口', async () => {
  const work = editor.onLoad({ date, mode: 'recent' })
  const soup = { food_name: '汤', quantity: null, unit: '', calories: 12, fat_g: 0 }
  reply({ groups: [{ date, meal_type: 'dinner', items: [meal, soup] }] })
  await work
  editor.reuseMeal(tap({ key: date + '/dinner' }))
  assert.match(editor.data.draftNutrition, /部分数据/)
  editor.editDraft(tap({ index: 0 }))
  input('grams', '200')
  editor.confirmItem(tap())
  const save = editor.save()
  const { items } = req().data
  assert.deepEqual(items[0], { ...meal, protein_g: 5.2, carbs_g: 51.8, fat_g: 0.6, quantity: 200, calories: 232 })
  assert.deepEqual(items[1], soup)
  reply({ success: true, meals: items })
  await save
  assert.equal(calls.modals.length, 0)
})

test('跨年七日趋势逐项统计，只让该项齐全的有记录日参与日均值', () => {
  const trend = weekView(days, date, 'protein')
  assert.equal(trend.count, 3)
  assert.equal(trend.average, 1.7)
  assert.equal(trend.columns[0].value, null)
  assert.equal(trend.columns[3].value, 0)
  assert.equal(trend.columns[3].partial, false)
  assert.equal(trend.columns[4].partial, true)
  assert.equal(weekView(days, date, 'kcal').count, 5)
  assert.throws(() => weekView(days, shiftDay(date, 1), 'carbs'))
  assert.deepEqual(nutrientRows(summaryFor([meal, rice])).map(row => row.coverage), Array(3).fill('已记 1/2 项'))
})

test('展开才请求周数据，切换指标不重取，错误可重试，旧日期响应不覆盖新日记', async () => {
  const load = diary.loadDay(date, true)
  reply(day)
  await load
  assert.equal(calls.requests.length, 1)
  const open = diary.toggleTrend()
  reply({ detail: '不可用' }, 503)
  await open
  assert.ok(diary.data.trendError)
  assert.equal(diary.data.macros[0].value, 2.6)
  const retry = diary.loadWeek()
  reply({ days })
  await retry
  diary.selectMetric(tap({ key: 'protein' }))
  assert.equal(diary.data.trend.average, 1.7)
  assert.equal(calls.requests.length, 3)
  const prev = diary.viewDate(tap({ date: days[1].date }))
  reply({ ...day, date: days[1].date })
  await new Promise(resolve => setImmediate(resolve))
  assert.match(req().url, /energy\/week\?date=2025-12-29/)
  const stale = req()
  session.set({ id: 2 }, { token: 'user-two' })
  const next = diary.loadDay(date, true)
  reply({ ...day, meals: [] })
  await next
  reply({ days }, 200, stale)
  await prev
  assert.equal(diary.data.expanded, false)
  assert.equal(diary.data.trend, null)
  assert.equal(diary.data.trendError, '')
  assert.equal(diary.data.macros[0].value, '—')
})
