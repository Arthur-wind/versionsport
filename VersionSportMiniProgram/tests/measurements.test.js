const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')
const env = installWxStub()
const { captured } = installMiniProgramRuntime()
const session = require('../core/session.js')
const { today, shiftDay } = require('../utils/energy.js')
const { parseForm, startDate, dashboard } = require('../utils/measurements.js')
require('../pages/measurements/measurements.js')

const page = captured.pages.at(-1)
const day = today()
const earlier = shiftDay(day, -1)
const req = () => env.calls.requests.at(-1)
const flush = () => new Promise(resolve => setImmediate(resolve))
const row = (measured_on, weight_kg, waist_cm = null, revision = 11) =>
  ({ measured_on, weight_kg, waist_cm, hip_cm: null, revision })
const event = dataset => ({ currentTarget: { dataset } })
const input = (key, value) => view.input({ ...event({ key }), detail: { value } })
const answer = confirm => env.calls.modals.at(-1).success({ confirm })

function loaded(records, request = req()) {
  const end = new URL(request.url).searchParams.get('end')
  request.success({ statusCode: 200, data: { success: true, start: startDate(end, 90), end, records } })
}

let view
beforeEach(() => {
  for (const calls of Object.values(env.calls)) calls.length = 0
  session.set({ id: 1, role: 'normal', weight_kg: 75 }, { token: 'test-measurements' })
  view = { ...page, data: { ...page.data }, setData(patch) { Object.assign(this.data, patch) } }
})

async function show(records) {
  const task = view.onShow()
  loaded(records)
  await task
}

test('体重和围度可单独填写，拒绝非法精度、越界或空提交', () => {
  assert.deepEqual(parseForm({ waist_cm: '77.2' }), { weight_kg: null, waist_cm: 77.2, hip_cm: null })
  assert.deepEqual(parseForm({ weight_kg: '20', hip_cm: '300' }), { weight_kg: 20, waist_cm: null, hip_cm: 300 })
  for (const value of ['-1', '1e2', '78.15', '0', '', '300.1', '19.9', '56..7']) {
    assert.throws(() => parseForm({ hip_cm: value }))
  }
})

test('7、30 和 90 天的曲线不填补缺失值，横轴按日期间隔排列', () => {
  const series = [row(shiftDay(day, -30), 60), row(shiftDay(day, -6), 70.2), row(earlier, null, 78.8), row(day, 68.1)]
  const week = dashboard(series, day, 7, 'weight_kg')
  assert.equal(week.trend.count, 2)
  assert.equal(week.trend.change, '-2.1')
  assert.equal(week.trend.lines[0].gap, true)
  assert.match(week.trend.points[0].pos, /left:0.00rpx/)
  assert.match(week.trend.points[1].pos, /left:518.00rpx/)
  assert.equal(week.entries[1].values[0].value, '—')
  assert.equal(dashboard(series, day, 30, 'weight_kg').entries.length, 3)
  assert.equal(dashboard(series, day, 90, 'weight_kg').trend.change, '+8.1')
  assert.equal(dashboard(series, day, 90, 'waist_cm').trend.count, 1)
  assert.equal(dashboard(series, day, 90, 'hip_cm').trend.count, 0)
  const flat = dashboard([row(earlier, 66), row(day, 66)], day, 7, 'weight_kg').trend
  assert.equal(flat.change, '0.0')
  assert.equal(flat.lines[0].gap, false)
  assert.doesNotMatch(flat.lines[0].style, /NaN|Infinity/)
  assert.equal(startDate('1900-01-01', 90), '1900-01-01')
})

test('统计按测量日期而非写入顺序计算，且不改动传入的数组', () => {
  const records = [row(day, 70), row(earlier, 72)]
  const { trend, entries } = dashboard(records, day, 7, 'weight_kg')
  assert.equal(trend.latest, '70.0')
  assert.equal(trend.change, '-2.0')
  assert.deepEqual(trend.points.map(p => p.day), [earlier, day])
  assert.deepEqual(entries.map(e => e.day), [day, earlier])
  assert.equal(records[0].measured_on, day)
})

test('今天已有 70 kg，补记昨天 72 kg 后立即更新趋势与明细，编辑器保留昨天的记录', async () => {
  const current = row(day, 70, 78)
  await show([current])
  const select = view.selectDate({ detail: { value: earlier } })
  const end = new URL(req().url).searchParams.get('end')
  loaded([current].filter(item => item.measured_on <= end))
  await select
  assert.equal(view.data.form.weight_kg, '')
  input('weight_kg', '72')
  input('waist_cm', '80')
  const pending = view.save()
  assert.equal(new URL(req().url).pathname, '/body/measurements/' + earlier)
  req().success({ statusCode: 200, data: { success: true, record: row(earlier, 72, 80, 12) } })
  await pending
  assert.equal(view.data.trend.latest, '70.0')
  assert.equal(view.data.trend.change, '-2.0')
  assert.deepEqual(view.rows.map(item => item.measured_on), [earlier, day])
  assert.deepEqual(view.data.entries.map(e => e.day), [day, earlier])
  assert.equal(view.data.date, earlier)
  assert.equal(view.data.revision, 12)
  assert.equal(view.data.form.weight_kg, '72.0')
  view.changeView(event({ metric: 'waist_cm', days: '7' }))
  assert.equal(view.data.trend.latest, '78.0')
  assert.equal(view.data.trend.change, '-2.0')
  assert.deepEqual(view.data.trend.points.map(p => p.day), [earlier, day])
  const refresh = view.onShow()
  loaded([row(earlier, 72, 80, 12), current])
  await refresh
  assert.equal(view.data.trend.latest, '78.0')
  assert.deepEqual(view.data.entries.map(e => e.day), [day, earlier])
})

test('选择当前周期外的历史日期时，趋势仍能包含该日和之前的记录', async () => {
  await show([row(day, 70)])
  const past = shiftDay(day, -30)
  const pending = view.changeDate(past)
  assert.equal(new URL(req().url).searchParams.get('end'), past)
  loaded([row(shiftDay(past, -29), 75), row(past, 73)])
  await pending
  assert.equal(view.data.trend.change, '-2.0')
  assert.equal(view.data.entries[0].day, past)
})

test('切换 7 天和 30 天跨过补记日时，趋势范围随之调整，保留当日草稿', async () => {
  const past = shiftDay(day, -7)
  const older = row(past, 72)
  const current = row(day, 70)
  await show([older, current])
  const select = view.changeDate(past)
  loaded([older, current])
  await select
  input('weight_kg', '72.5')
  const week = view.changeView(event({ days: '7' }))
  assert.equal(new URL(req().url).searchParams.get('end'), past)
  loaded([older])
  await week
  assert.equal(view.data.trend.latest, '72.0')
  assert.equal(view.data.form.weight_kg, '72.5')
  const month = view.changeView(event({ days: '30' }))
  assert.equal(new URL(req().url).searchParams.get('end'), day)
  loaded([older, current])
  await month
  assert.equal(view.data.trend.latest, '70.0')
  assert.equal(view.data.form.weight_kg, '72.5')
  assert.equal(view.data.dirty, true)
})

test('普通账号首次保存单项，更新图表但保留原资料体重', async () => {
  await show([])
  assert.equal(req().header.Authorization, 'Bearer test-measurements')
  assert.equal(new URL(req().url).pathname, '/body/measurements')
  assert.equal(new URL(req().url).searchParams.get('days'), '90')
  assert.equal(view.data.trend.count, 0)
  input('waist_cm', '17.5')
  await view.save()
  assert.match(view.data.hint, /腰围/)
  input('waist_cm', '76.5')
  const pending = view.save()
  await view.save()
  assert.equal(env.calls.requests.length, 2)
  assert.equal(req().method, 'PUT')
  assert.equal(new URL(req().url).pathname, '/body/measurements/' + day)
  assert.deepEqual(req().data, { weight_kg: null, waist_cm: 76.5, hip_cm: null, revision: 0 })
  req().success({ statusCode: 200, data: { success: true, record: row(day, null, '76.5') } })
  await pending
  assert.equal(view.data.metric, 'waist_cm')
  assert.equal(view.data.trend.latest, '76.5')
  assert.equal(view.data.form.weight_kg, '')
  assert.equal(view.data.dirty, false)
  assert.equal(session.getUser().weight_kg, 75)
})

test('切换曲线和周期不用重复读取，修改前先确认清除部分数据，删除整日需确认', async () => {
  await show([row(earlier, 66), row(day, 67, 78)])
  view.changeView(event({ days: '7' }))
  view.changeView(event({ metric: 'waist_cm' }))
  assert.equal(view.data.days, 7)
  assert.equal(view.data.trend.count, 1)
  input('waist_cm', '')
  const cancel = view.save()
  answer(false)
  await cancel
  assert.equal(env.calls.requests.length, 1)
  const update = view.save()
  assert.match(env.calls.modals.at(-1).content, /腰围/)
  answer(true)
  await flush()
  assert.deepEqual(req().data, { weight_kg: 67, waist_cm: null, hip_cm: null, revision: 11 })
  req().success({ statusCode: 200, data: { success: true, record: row(day, 67, null, 13) } })
  await update
  assert.equal(view.data.metric, 'weight_kg')
  const remove = view.remove()
  await view.remove()
  assert.equal(env.calls.modals.length, 3)
  answer(true)
  await flush()
  assert.equal(req().method, 'DELETE')
  assert.match(req().url, /\?revision=13$/)
  req().success({ statusCode: 200, data: { success: true, measured_on: day } })
  await remove
  assert.equal(view.data.entries.length, 1)
  assert.equal(view.data.revision, 0)
  assert.equal(view.data.trend.latest, '66.0')
})

test('补记有日期限制，切日时不丢草稿且晚返回请求不能覆盖最新结果', async () => {
  await show([])
  await view.changeDate(shiftDay(day, 1))
  await view.changeDate('2024-02-30')
  await view.changeDate('1899-12-31')
  input('weight_kg', '66')
  const cancel = view.changeDate(earlier)
  answer(false)
  await cancel
  assert.equal(view.data.date, day)
  assert.equal(view.data.form.weight_kg, '66')
  assert.equal(env.calls.requests.length, 1)
  const pending = view.changeDate(earlier)
  answer(true)
  await flush()
  const stale = req()
  const now = view.backToday()
  loaded([row(day, 80)])
  await now
  loaded([row(earlier, 81)], stale)
  await pending
  assert.equal(view.data.date, day)
  assert.equal(view.data.form.weight_kg, '80.0')
})

test('冲突只重新读取，旧版本草稿不覆盖他处更新', async () => {
  await show([row(day, 73)])
  input('weight_kg', '69')
  const task = view.save()
  req().success({ statusCode: 409, data: { detail: '冲突' } })
  await flush()
  assert.equal(req().method, 'GET')
  loaded([row(day, 70, null, 14)])
  await task
  assert.equal(view.data.form.weight_kg, '70.0')
  assert.equal(view.data.dirty, false)
  assert.equal(view.data.busy, false)
  assert.equal(env.calls.requests.filter(r => r.method === 'PUT').length, 1)
})

test('读取失败有重试入口，重复记录不能编辑', async () => {
  const pending = view.onShow()
  req().success({ statusCode: 503, data: { detail: '服务忙' } })
  await pending
  assert.equal(view.data.error, '服务忙')
  const invalid = view.retry()
  loaded([row(day, 60), row(day, 65)])
  await invalid
  assert.ok(view.data.error)
  assert.equal(view.ready(), false)
  const retry = view.retry()
  loaded([])
  await retry
  assert.equal(view.ready(), true)
})

test('未登录不发请求，后台切号清除草稿和历史，旧确认框不可写入新账号', async () => {
  session.clear()
  await view.onShow()
  assert.equal(env.calls.requests.length, 0)
  session.set({ id: 11 }, { token: 'session-11' })
  await show([row(day, 64.5)])
  input('weight_kg', '65')
  view.onHide()
  assert.equal(view.data.form.weight_kg, '')
  await show([row(day, 64.5)])
  assert.equal(view.data.form.weight_kg, '65')
  const remove = view.remove()
  session.set({ id: 12 }, { token: 'session-12' })
  answer(true)
  await remove
  assert.equal(view.data.loggedIn, false)
  assert.equal(view.data.entries.length, 0)
  await show([])
  assert.equal(view.data.form.weight_kg, '')
  assert.equal(env.calls.requests.filter(r => r.method === 'DELETE').length, 0)
})
