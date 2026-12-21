const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')
const env = installWxStub()
const { captured } = installMiniProgramRuntime()
const session = require('../core/session.js')
const { formFor, toItem, sumCalories, historyView } = require('../utils/meal-draft.js')
require('../utils/config.js').debugNetwork = false
require('../pages/energy/energy.js')
require('../pages/energy/meal.js')

const page = captured.pages.at(-1)
const date = '2026-03-01'
const rice = { food_name: '米饭', calories: 174, quantity: 150, unit: '克' }
const soup = { food_name: '番茄汤', calories: 52.1, quantity: null, unit: '' }
const group = { date: '2026-02-28', meal_type: 'lunch', items: [
  { ...rice, id: 5, date: '2026-02-28', meal_type: 'lunch' }, { ...soup, id: 6 }
] }
const tap = (dataset = {}) => ({ currentTarget: { dataset } })
const input = (field, value) => view.changeField({ ...tap({ field }), detail: { value } })
const search = value => view.onSearch({ detail: { value } })
const req = () => env.calls.requests.at(-1)
const reply = (data, statusCode = 200) => req().success({ data, statusCode })
const create = definition => ({ ...definition, data: { ...definition.data }, setData(patch) { Object.assign(this.data, patch) } })
let view
beforeEach(() => {
  for (const calls of Object.values(env.calls)) calls.length = 0
  session.set({ id: 1 }, { token: 'meal-one' })
  view = create(page)
})

async function openHistory(groups = [group]) {
  const work = view.onLoad({ date, type: 'dinner', mode: 'recent' })
  assert.equal(new URL(req().url).pathname, '/energy/meals/recent')
  reply({ success: true, groups })
  await work
}

function addRice() {
  search('白米饭')
  view.chooseFood(tap({ index: 0 }))
  view.choosePortion(tap({ grams: 150 }))
  view.confirmItem(tap())
}

test('份量换算按项舍入，手填总热量不随食用量变化，保留历史单位和零热量', () => {
  const form = formFor(rice)
  assert.ok(form.food)
  assert.equal(toItem({ ...form, grams: '12.50' }).calories, 14.5)
  assert.equal(toItem({ ...formFor(soup), grams: '230' }).calories, 52.1)
  assert.deepEqual(toItem(formFor({ ...soup, calories: 0, quantity: 1, unit: '份' })), { ...soup, calories: 0, quantity: 1, unit: '份' })
  assert.equal(sumCalories([{ calories: 0.1 }, { calories: '0.2' }]), 0.3)
  for (const grams of ['', '0', '-1', '2.005', '100000', '1e2']) assert.throws(() => toItem({ ...form, grams }))
  for (const calories of ['', '-1', '100000', '1.12']) assert.throws(() => toItem({ ...formFor(soup), calories }))
  assert.throws(() => toItem({ ...formFor(soup), name: '  ' }))
})

test('查询和分类叠加，搜不到时手动填写沿用名称，清空不会误选', () => {
  view.onLoad({ date })
  view.chooseCategory(tap({ category: '肉蛋' }))
  search('jidan')
  assert.ok(view.data.foods.length && view.data.foods.every(f => f.category === '肉蛋'))
  view.chooseCategory(tap({ category: '水果' }))
  assert.equal(view.data.foods.length, 0)
  view.clearSearch()
  assert.ok(view.data.foods.length && view.data.foods.every(f => f.category === '水果'))
  search('番茄汤')
  view.manual()
  assert.equal(view.data.form.name, '番茄汤')
  view.confirmItem(tap())
  assert.equal(view.data.draft.length, 0)
  assert.equal(env.calls.requests.length, 0)
})

test('混合添加、改重量、切餐次、移除、离页提醒与单笔提交', async () => {
  const guards = []
  wx.enableAlertBeforeUnload = () => guards.push(true)
  wx.disableAlertBeforeUnload = () => guards.push(false)
  view.onLoad({ date, type: 'breakfast' })
  addRice()
  view.manual()
  input('name', ' 番茄汤 ')
  input('calories', '52.1')
  view.confirmItem(tap())
  assert.equal(view.data.total, 226.1)
  view.openDraft()
  view.editDraft(tap({ index: 0 }))
  input('grams', '100')
  view.confirmItem(tap())
  assert.equal(view.data.total, 168.1)
  view.removeDraft(tap({ index: 0 }))
  assert.equal(view.data.total, 52.1)
  view.closeDraft()
  view.chooseType(tap({ type: 'snack' }))
  const work = view.save()
  assert.equal(new URL(req().url).pathname, '/energy/meals')
  assert.deepEqual(req().data, { ...soup, date, meal_type: 'snack', client_record_key: view.recordKey })
  reply({ success: true, meal: soup })
  await work
  assert.deepEqual(guards, [true, false])
  assert.equal(env.calls.navigations.at(-1).type, 'navigateBack')
})

test('点只存这一项直接提交，重复点击不会新增多份', async () => {
  view.onLoad({ date, type: 'lunch' })
  search('mifan')
  view.chooseFood(tap({ index: 0 }))
  input('grams', '150')
  const work = view.confirmItem(tap({ save: true }))
  view.confirmItem(tap({ save: true }))
  assert.equal(req().data.calories, 174)
  assert.equal(env.calls.requests.length, 1)
  reply({ success: true, meal: { ...rice, protein_g: 3.9, carbs_g: 38.9, fat_g: 0.5 } })
  await work
})

test('同名食物每餐计一次，优先使用最近一次的份量，支持别名和手填名称过滤', () => {
  const duplicate = { ...group, items: [{ ...rice, quantity: 100, calories: 116 }, ...group.items] }
  const previous = { ...group, date: '2026-02-27', items: [{ ...rice, quantity: 80, calories: 92.8 }] }
  const { frequent, recent } = historyView([duplicate, previous], '白 米 饭')
  assert.deepEqual(frequent, [{ ...rice, count: 2 }])
  assert.equal(recent[0].count, 3)
  assert.equal(recent[0].total, 342.1)
  assert.equal(historyView([group], '番 茄 汤').frequent[0].calories, 52.1)
})

test('复用整餐先预览，不携带来源 id 或旧日期，连按只发一次批量请求', async () => {
  await openHistory()
  const event = tap({ key: view.data.recent[0].key })
  view.reuseMeal(event)
  view.reuseMeal(event)
  assert.equal(view.data.reviewing, true)
  assert.equal(view.data.draft.length, 2)
  assert.equal(env.calls.requests.length, 1)
  const work = view.save()
  view.save()
  assert.equal(env.calls.requests.length, 2)
  assert.equal(new URL(req().url).pathname, '/energy/meals/batch')
  assert.deepEqual(req().data, { date, meal_type: 'dinner', client_record_key: view.recordKey, items: [rice, soup] })
  reply({ success: true, meals: [rice, soup] })
  await work
  assert.equal(env.calls.navigations.length, 1)
})

test('常吃食物一键加入，再点已加入仅查看清单，移除最后一项后可重新加入', async () => {
  await openHistory()
  view.quickAdd(tap({ index: 0 }))
  assert.equal(view.data.inDraft['food:米饭'], true)
  assert.equal(view.data.total, 174)
  view.quickAdd(tap({ index: 0 }))
  assert.equal(view.data.reviewing, true)
  assert.equal(view.data.draft.length, 1)
  view.removeDraft(tap({ index: 0 }))
  assert.equal(view.data.total, 0)
  assert.deepEqual(view.data.inDraft, {})
  assert.equal(view.data.reviewing, false)
  view.quickAdd(tap({ index: 1 }))
  assert.equal(view.data.total, 52.1)
  assert.equal(env.calls.requests.length, 1)
})

test('复用后可单独改料，修改不影响原历史，超过 30 项不部分追加', async () => {
  await openHistory([{ ...group, items: Array.from({ length: 30 }, () => rice), truncated: true }])
  view.reuseMeal(tap({ key: view.data.recent[0].key }))
  view.editDraft(tap({ index: 0 }))
  input('grams', '200')
  view.confirmItem(tap())
  assert.equal(view.data.draft[0].calories, 232)
  assert.equal(view.history[0].items[0].calories, 174)
  view.closeDraft()
  view.reuseMeal(tap({ key: view.data.recent[0].key }))
  assert.equal(view.data.draft.length, 30)
  assert.equal(new Set(view.data.draft.map(item => item.lineId)).size, 30)
  assert.match(env.calls.toasts.at(-1).title, /30/)
})

test('批量请求超时和不完整响应都保留原请求重试，确定成功后才退出', async () => {
  await openHistory()
  view.reuseMeal(tap({ key: view.data.recent[0].key }))
  const work = view.save()
  const payload = structuredClone(req().data)
  req().fail({ errMsg: 'request:fail timeout' })
  await work
  assert.equal(view.data.uncertain, true)
  view.chooseType(tap({ type: 'breakfast' }))
  view.removeDraft(tap({ index: 0 }))
  assert.equal(view.data.type, 'dinner')
  assert.equal(view.data.draft.length, 2)
  const retry = view.save()
  assert.deepEqual(req().data, payload)
  reply({ success: true, meals: [soup] })
  await retry
  assert.equal(env.calls.navigations.length, 0)
  const again = view.save()
  assert.deepEqual(req().data, payload)
  reply({ success: true, meals: [rice, soup] })
  await again
  assert.equal(env.calls.navigations.at(-1).type, 'navigateBack')
})

test('重试时已有记录被修改，停止重复提交并提示返回核对', async () => {
  await openHistory()
  view.reuseMeal(tap({ key: view.data.recent[0].key }))
  const work = view.save()
  reply({ detail: '原记录有变化' }, 409)
  await work
  assert.equal(view.data.conflict, true)
  view.save()
  assert.equal(env.calls.requests.length, 2)
  assert.equal(env.calls.navigations.length, 0)
})

test('常吃单项沿用上次份量，手填数据保持手填；历史暂不可用时仍可单独记餐', async () => {
  const work = view.onLoad({ date, mode: 'recent' })
  reply({ detail: '服务不可用' }, 503)
  await work
  assert.ok(view.data.recentError)
  view.switchMode(tap({ mode: 'library' }))
  addRice()
  assert.equal(view.data.total, 174)
  const retry = view.switchMode(tap({ mode: 'recent' }))
  reply({ groups: [group] })
  await retry
  view.chooseFrequent(tap({ index: 0 }))
  assert.equal(view.data.form.grams, '150')
  view.closeForm()
  search('汤')
  view.chooseFrequent(tap({ index: 0 }))
  assert.equal(view.data.form.food, null)
  view.confirmItem(tap())
  assert.equal(view.data.total, 226.1)
})

test('旧记录继续逐项编辑或删除，不调用新增接口', async () => {
  const work = view.onLoad({ date, id: '5' })
  reply({ date, meals: group.items })
  await work
  assert.equal(view.data.form.grams, '150')
  view.chooseType(tap({ type: 'snack' }))
  input('grams', '200')
  const save = view.confirmItem(tap())
  assert.equal(req().method, 'PUT')
  assert.equal(new URL(req().url).pathname, '/energy/meals/5')
  assert.equal(req().data.calories, 232)
  assert.equal(req().data.meal_type, 'snack')
  reply({ detail: '请重试' }, 422)
  await save
  assert.equal(view.data.form.grams, '200')
  view.remove()
  env.calls.modals.at(-1).success({ confirm: true })
  assert.equal(req().method, 'DELETE')
  reply({ success: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(env.calls.navigations.length, 1)
})

test('切换账号时旧历史响应作废，清单不能跨账号保存', async () => {
  view.onLoad({ date })
  addRice()
  const work = view.switchMode(tap({ mode: 'recent' }))
  session.set({ id: 2 }, { token: 'meal-two' })
  reply({ groups: [group] })
  await work
  assert.equal(view.data.recent.length, 0)
  view.save()
  assert.equal(env.calls.requests.length, 1)
  view.onShow()
  assert.equal(view.data.draft.length, 0)
  assert.equal(env.calls.navigations.at(-1).type, 'reLaunch')
})

test('从日记点复用保留补记日期，未登录时不请求个人历史', () => {
  const diary = create(captured.pages.at(-2))
  diary.setData({ date, loggedIn: true })
  diary.addMeal(tap({ mode: 'recent' }))
  assert.equal(env.calls.navigations.at(-1).opts.url, '/pages/energy/meal?date=' + date + '&mode=recent')
  session.clear()
  view.onLoad({ date, mode: 'recent' })
  assert.equal(env.calls.navigations.at(-1).opts.url, '/pages/login/login')
  assert.equal(env.calls.requests.length, 0)
})
