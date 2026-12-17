const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')

const env = installWxStub()
const { captured } = installMiniProgramRuntime()
const session = require('../core/session.js')
const { today, shiftDay } = require('../utils/energy.js')
require('../pages/record-manage/record-manage.js')
const page = captured.pages.at(-1)
const plan = { id: 42, time: '17:35', kind: '计划训练', names: ['深蹲', '俯卧撑'], duration_seconds: 95, size: 3 }
const photo = { id: 41, time: '12:15', kind: '照片快评', names: ['平板支撑'], duration_seconds: 0, size: 1 }
const timed = { id: 40, time: '10:30', kind: '计时训练', names: ['开合跳'], duration_seconds: 90, size: 1 }
const click = id => ({ currentTarget: { dataset: { id } } })
const step = step => ({ currentTarget: { dataset: { step } } })
const request = () => env.calls.requests.at(-1)
const urlOf = req => new URL(req.url)
const confirm = answer => env.calls.modals.at(-1).success({ confirm: answer })
const loaded = (records, req = request()) => req.success({
  statusCode: 200, data: { success: true, date: urlOf(req).searchParams.get('date'), records }
})
const flush = () => new Promise(resolve => setImmediate(resolve))

let view
beforeEach(() => {
  for (const calls of Object.values(env.calls)) calls.length = 0
  session.set({ id: 10 }, { token: 'synthetic-user-10' })
  view = { ...page, data: { ...page.data }, setData(patch) { Object.assign(this.data, patch) } }
})

async function show(records = [plan, photo, timed]) {
  const pending = view.onShow()
  loaded(records)
  await pending
}

test('初始加载北京时间今天的所有记录，正确区分整场、照片和独立训练', async () => {
  const pending = view.onShow()
  assert.equal(view.data.loading, true)
  assert.equal(urlOf(request()).pathname, '/user/privacy/records')
  assert.equal(urlOf(request()).searchParams.get('date'), today())
  assert.equal(request().header.Authorization, 'Bearer synthetic-user-10')
  loaded([plan, photo, timed])
  await pending
  assert.equal(view.data.loading, false)
  assert.equal(view.data.total, 5)
  assert.equal(view.data.records.length, 3)
  assert.equal(view.data.records[0].names, '深蹲、俯卧撑')
  assert.equal(view.data.records[0].duration, '1 分 35 秒')
  assert.equal(view.data.records[1].photo, true)
  assert.equal(view.data.records[1].duration, '')
  assert.equal(view.data.records[2].duration, '1 分 30 秒')
})

test('切换日期时旧列表失效，晚返回的请求不能覆盖新日期，禁止超出范围', async () => {
  await show()
  await view.stepDate(step(1))
  await view.pickDate({ detail: { value: '2025-02-31' } })
  await view.pickDate({ detail: { value: '1899-12-31' } })
  assert.equal(env.calls.requests.length, 1)
  const yesterday = view.stepDate(step(-1))
  const earlier = request()
  assert.equal(view.data.date, shiftDay(today(), -1))
  assert.equal(view.data.records.length, 0)
  const current = view.stepDate(step(1))
  loaded([timed])
  await current
  loaded([plan], earlier)
  await yesterday
  assert.equal(view.data.date, today())
  assert.equal(view.data.records[0].id, timed.id)
  const previous = view.pickDate({ detail: { value: '2024-02-29' } })
  loaded([])
  await previous
  assert.equal(view.data.date, '2024-02-29')
  const now = view.backToday()
  loaded([])
  await now
  assert.equal(view.data.date, today())
})

test('空列表、读取失败、错误日期、重复或缺失条数的记录保持不可删除，可重新加载', async () => {
  const pending = view.onShow()
  request().success({ statusCode: 503, data: { detail: '读取失败' } })
  await pending
  assert.equal(view.data.error, '读取失败')
  for (const data of [
    { date: '2020-05-12', records: [photo] },
    { date: today(), records: [photo, photo] },
    { date: today(), records: [{ ...plan, size: 0 }] }
  ]) {
    const retry = view.retry()
    request().success({ statusCode: 200, data: { success: true, ...data } })
    await retry
    assert.ok(view.data.error)
    assert.equal(view.data.total, 0)
    await view.deleteRecord(click(photo.id))
    assert.equal(env.calls.modals.length, 0)
  }
  const retry = view.retry()
  loaded([])
  await retry
  assert.equal(view.data.loading, false)
  assert.equal(view.data.error, '')
  assert.deepEqual(view.data.records, [])
})

test('取消或系统弹窗失败不触发删除，重复点击及确认中切换日期被拦截', async () => {
  await show()
  const pending = view.deleteRecord(click(42))
  await view.deleteRecord(click(41))
  await view.stepDate(step(-1))
  assert.equal(env.calls.modals.length, 1)
  assert.equal(view.data.date, today())
  const modal = env.calls.modals[0]
  assert.match(modal.title, /整场/)
  assert.ok(modal.content.includes(today()))
  assert.match(modal.content, /17:35.*计划训练\n深蹲、俯卧撑/)
  assert.match(modal.content, /共 3 条记录.*计划完成状态和签到奖励不变/)
  confirm(false)
  await pending
  const again = view.deleteRecord(click(41))
  env.calls.modals.at(-1).fail()
  await again
  assert.equal(env.calls.requests.length, 1)
  assert.equal(view.data.busyId, 0)
  assert.equal(view.data.total, 5)
})

test('确认整场删除时携带页面显示的真实条数，成功后保留其他卡片', async () => {
  await show()
  const pending = view.deleteRecord({ currentTarget: { dataset: { id: '42', size: 1 } } })
  confirm(true)
  await flush()
  assert.equal(request().method, 'DELETE')
  assert.equal(urlOf(request()).pathname + urlOf(request()).search, '/user/privacy/records/42?size=3')
  request().success({ statusCode: 200, data: { success: true, removed: 3 } })
  await pending
  assert.deepEqual(view.data.records.map(record => record.id), [41, 40])
  assert.equal(view.data.total, 2)
  assert.equal(view.data.busyId, 0)
  assert.match(env.calls.toasts.at(-1).title, /已删除 3 条/)
})

test('单独删除照片快评，成功后进入空状态', async () => {
  await show([photo])
  const pending = view.deleteRecord(click(41))
  assert.match(env.calls.modals[0].title, /照片快评/)
  confirm(true)
  await flush()
  assert.equal(urlOf(request()).search, '?size=1')
  request().success({ statusCode: 200, data: { success: true, removed: 1 } })
  await pending
  assert.equal(view.data.total, 0)
  assert.deepEqual(view.data.records, [])
})

test('记录变化、已被删除或结果未确认时重新读取列表，不自动再次删除', async () => {
  for (const statusCode of [409, 404, 503, 200]) {
    await show()
    const pending = view.deleteRecord(click(42))
    confirm(true)
    await flush()
    const count = env.calls.requests.length
    request().success({ statusCode, data: { success: statusCode === 200, removed: 1 } })
    await flush()
    assert.equal(env.calls.requests.length, count + 1)
    assert.equal(request().method, 'GET')
    loaded([photo])
    await pending
    assert.equal(view.data.total, 1)
    assert.equal(view.data.busyId, 0)
    assert.equal(view.data.records[0].id, 41)
    assert.equal(env.calls.toasts.at(-1).icon, 'none')
  }
  assert.equal(env.calls.requests.filter(req => req.method === 'DELETE').length, 4)
})

test('未登录不读取数据，账户切换后旧请求不显示旧记录', async () => {
  session.clear()
  await view.onShow()
  assert.equal(env.calls.requests.length, 0)
  session.set({ id: 11 }, { token: 'synthetic-user-11' })
  const earlier = view.onShow()
  session.set({ id: 12 }, { token: 'synthetic-user-12' })
  loaded([plan])
  await earlier
  assert.deepEqual(view.data.records, [])
  await show([photo])
  assert.equal(request().header.Authorization, 'Bearer synthetic-user-12')
  assert.equal(view.data.total, 1)
})

test('确认期间换号、重新登录或页面隐藏都不会提交旧的删除请求', async () => {
  for (const invalidate of [
    () => session.set({ id: 12 }, { token: 'new-account' }),
    () => session.set({ id: 12 }, { token: 'renewed' }),
    () => view.onHide(),
    () => view.onUnload()
  ]) {
    await show()
    const pending = view.deleteRecord(click(42))
    invalidate()
    confirm(true)
    await pending
    assert.equal(env.calls.requests.filter(req => req.method === 'DELETE').length, 0)
  }
})

test('删除请求发出后切号，旧响应不能修改新账号列表或提示成功', async () => {
  await show()
  const pending = view.deleteRecord(click(42))
  confirm(true)
  await flush()
  const stale = request()
  session.set({ id: 12 }, { token: 'another' })
  await show([photo])
  stale.success({ statusCode: 200, data: { success: true, removed: 3 } })
  await pending
  assert.equal(view.data.total, 1)
  assert.equal(view.data.records[0].id, 41)
  assert.equal(env.calls.toasts.length, 0)
})

test('删除已发出后切换后台再返回，同日列表等待删除完成后再读取', async () => {
  await show()
  const pending = view.deleteRecord(click(42))
  confirm(true)
  await flush()
  const deletion = request()
  view.onHide()
  const reloaded = view.onShow()
  assert.equal(request(), deletion)
  assert.equal(view.data.loading, true)
  deletion.success({ statusCode: 200, data: { success: true, removed: 3 } })
  await pending
  await flush()
  assert.equal(request().method, 'GET')
  loaded([photo, timed])
  await reloaded
  assert.equal(view.data.total, 2)
  assert.equal(view.data.busyId, 0)
})
