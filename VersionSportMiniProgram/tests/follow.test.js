const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')
const { advance, buildRoutine, clock, initialState, timerView } = require('../utils/follow.js')

const { wx, calls } = installWxStub()
const { captured, appStub } = installMiniProgramRuntime()
const session = require('../core/session.js')
require('../pages/follow/follow.js')
const definition = captured.pages[0]
const items = [
  { exercise_type: 'squat', sets: [{ duration_seconds: 2 }, { duration_seconds: 4 }] },
  { exercise_type: 'plank', sets: [{ duration_seconds: 3 }] }
]
const plan = { id: 42, user_id: 7, status: 'pending', title: '居家组合', items }
const realNow = Date.now
let now, screen, pages

beforeEach(() => {
  now = 10000
  Date.now = () => now
  pages = []
  screen = []
  wx.setKeepScreenOn = opts => screen.push(opts.keepScreenOn)
  for (const entries of Object.values(calls)) entries.length = 0
  session.set({ id: 7, role: 'normal' }, { token: 'session-7' })
  appStub.followDrafts = null
})
afterEach(() => {
  for (const p of pages) if (!p.unloaded) p.onUnload()
  Date.now = realNow
})

function page() {
  const p = { ...definition, data: structuredClone(definition.data), setData(data) { Object.assign(this.data, data) } }
  pages.push(p)
  return p
}
async function open(data = plan, role = 'normal') {
  const p = page()
  const loading = p.onLoad({ id: '42' })
  p.onShow()
  const request = calls.requests.at(-1)
  assert.equal(new URL(request.url).pathname, '/training-plans/home')
  request.success({ statusCode: 200, data: { success: true, role, plans: [data] } })
  await loading
  return p
}
function tick(p, milliseconds) {
  now += milliseconds
  p.transition('tick')
}
async function review() {
  const p = await open()
  p.start()
  tick(p, 5000)
  tick(p, 2000)
  p.skipRest()
  tick(p, 4000)
  p.skipRest()
  tick(p, 3000)
  assert.equal(p.data.phase, 'review')
  return p
}

test('按动作和组的原顺序展开，只为相邻组安排休息', () => {
  const routine = buildRoutine(items)
  assert.deepEqual(routine.groups.map(g => [g.id, g.number, g.seconds, g.rest]), [
    ['squat', 1, 2, 0], ['squat', 2, 4, 20], ['plank', 1, 3, 30]
  ])
  assert.equal(routine.active, 9)
  assert.equal(routine.total, 64)
  assert.equal(clock(3601), '01:00:01')
  assert.equal(buildRoutine([items[1]]).total, 8)
  for (const value of [[], null, [{ ...items[0], exercise_type: 'unknown' }], [{ ...items[0], sets: [] }],
    [{ ...items[0], sets: [{ duration_seconds: 0 }] }]]) assert.throws(() => buildRoutine(value))
})

test('计时器按毫秒消耗，回调延迟不跳过实练，时钟异常时暂停', () => {
  const routine = buildRoutine(items)
  const start = advance(routine, initialState(), 'start', 0)
  const late = advance(routine, start, 'tick', 4123)
  assert.equal(late.remaining, 877)
  const work = advance(routine, late, 'tick', 8000)
  assert.equal(work.phase, 'work')
  assert.equal(work.remaining, 2000)
  assert.equal(advance(routine, work, 'skipRest', 8100), work)
  for (const time of [7000, 80000]) {
    const paused = advance(routine, work, 'tick', time)
    assert.equal(timerView(routine, paused).paused, true)
    assert.equal(paused.remaining, 2000)
  }
})

test('普通用户可自动完成整套跟练，结束前不允许提交，结束后等待明确确认', async () => {
  const p = await open()
  assert.equal(p.data.totalTime, '01:04')
  p.start()
  tick(p, 5000)
  assert.equal(p.data.current.name, '深蹲')
  tick(p, 2000)
  assert.equal(p.data.phase, 'rest')
  assert.equal(p.data.current.number, 2)
  await p.submit()
  for (let i = 0; i < 4; i++) tick(p, 5000)
  assert.equal(p.data.activeTime, '00:02')
  tick(p, 4000)
  assert.equal(p.data.current.name, '平板支撑')
  assert.equal(p.data.timer, '00:30')
  for (let i = 0; i < 6; i++) tick(p, 5000)
  tick(p, 3000)
  assert.deepEqual(screen, [true, false])
  assert.equal(p.data.phase, 'review')
  assert.equal(p.data.activeTime, '00:09')
  assert.equal(p.data.progress, 100)
  assert.equal(calls.requests.length, 1)
  assert.equal(calls.uploads.length, 0)
  assert.equal(p.interval, null)
})

test('发现当天已保存的同动作记录时，取消不启动，确认后才开练', async () => {
  const p = await open({ ...plan, matching_records: [{ id: 999 }] })
  for (const confirm of [false, true]) {
    p.start()
    const modal = calls.modals.at(-1)
    assert.match(modal.content, /另计一场/)
    modal.success({ confirm })
    modal.complete()
    assert.equal(p.data.phase, confirm ? 'prepare' : 'ready')
  }
})

test('切后台暂停，返回和重新进入同一计划保留剩余毫秒，重启跟练不新增记录', async () => {
  const p = await open()
  p.start()
  tick(p, 5000)
  now += 375
  p.onHide()
  assert.equal(p.data.paused, true)
  assert.equal(p.interval, null)
  tick(p, 50000)
  p.onShow()
  assert.equal(p.state.remaining, 1625)
  p.resume()
  tick(p, 625)
  p.onUnload()
  const restored = await open()
  assert.equal(restored.data.phase, 'work')
  assert.equal(restored.data.paused, true)
  assert.equal(restored.state.remaining, 1000)
  restored.resume()
  tick(restored, 1000)
  restored.pause()
  restored.skipRest()
  assert.equal(restored.data.phase, 'rest')
  restored.reset()
  calls.modals.at(-1).success({ confirm: true })
  assert.equal(restored.data.phase, 'ready')
  assert.equal(appStub.followDrafts.plans[42], undefined)
  assert.equal(calls.requests.length, 2)
})

test('只允许本人待办计划，切号、修改组序列或失效登录均不恢复进度', async () => {
  assert.match((await open({ ...plan, user_id: 8 })).data.error, /未找到/)
  assert.match((await open({ ...plan, status: 'completed' })).data.error, /已结束/)
  const a = await review()
  a.onUnload()
  const b = await open({ ...plan, items: items.slice(1) })
  assert.equal(b.data.phase, 'ready')
  b.start()
  b.onHide()
  session.set({ id: 8 }, { token: 'session-8' })
  b.onShow()
  assert.match(b.data.error, /登录状态/)
  assert.equal((await open({ ...plan, user_id: 8 })).data.phase, 'ready')
  session.clear()
  const count = calls.requests.length
  const guest = page()
  await guest.onLoad({ id: '42' })
  assert.match(guest.data.error, /登录/)
  assert.equal(calls.requests.length, count)
})

test('跳过休息仍须按序完成各组，双击只提交一次，失败可恢复并重试', async () => {
  const p = await review()
  const pending = p.submit()
  await p.submit()
  assert.equal(calls.requests.length, 2)
  const req = calls.requests[1]
  assert.equal(new URL(req.url).pathname, '/training-plans/follow/finish')
  assert.equal(req.method, 'POST')
  assert.deepEqual(req.data, { plan_id: 42, seconds: [2, 4, 3] })
  req.success({ statusCode: 503, data: { message: '请稍后重试' } })
  await pending
  assert.equal(p.data.saved, false)
  assert.match(p.data.saveError, /重试/)
  p.onUnload()
  const q = await open()
  assert.equal(q.data.phase, 'review')
  const retry = q.submit()
  calls.requests.at(-1).success({ statusCode: 200, data: { success: true, follow_status: 'replayed' } })
  await retry
  assert.equal(q.data.replayed, true)
  assert.equal(q.data.saved, true)
  assert.equal(appStub.followDrafts.plans[42], undefined)
  await q.submit()
  assert.equal(calls.requests.length, 4)
})

test('打卡成功展示奖励，计划冲突不显示成功且不再重复提交', async () => {
  const p = await review()
  const pending = p.submit()
  calls.requests.at(-1).success({ statusCode: 200, data: { success: true, follow_status: 'saved', earned_coins: 3 } })
  await pending
  assert.equal(p.data.saved, true)
  assert.equal(p.data.earned, 3)
  const q = await review()
  const conflict = q.submit()
  calls.requests.at(-1).success({ statusCode: 409, data: { detail: '已手动打卡' } })
  await conflict
  assert.equal(q.data.saved, false)
  assert.match(q.data.error, /手动打卡/)
  await q.submit()
  assert.equal(calls.requests.length, 4)
})

test('旧账号的打卡响应不会写入新会话', async () => {
  const p = await review()
  const pending = p.submit()
  session.set({ id: 8 }, { token: 'session-8' })
  calls.requests.at(-1).success({ statusCode: 200, data: { success: true, follow_status: 'saved' } })
  await pending
  assert.equal(p.data.saved, false)
  p.onShow()
  assert.equal(p.data.title, '')
  assert.equal(p.data.current, null)
})

test('跟练本身免费，个性化计划以服务端会员身份为准，失去权限不保留进度', async () => {
  const personal = { ...plan, items: [items[1]], source_type: 'vip_slim' }
  assert.match((await open(personal)).data.error, /VIP/)
  const p = await open(personal, 'vip')
  p.start()
  tick(p, 5000)
  tick(p, 3000)
  assert.equal(p.data.phase, 'review')
  const pending = p.submit()
  calls.requests.at(-1).success({ statusCode: 403, data: { message: '仅对 VIP 开放' } })
  await pending
  assert.match(p.data.error, /VIP/)
  assert.equal(p.data.movements.length, 0)
  assert.equal(appStub.followDrafts.plans[42], undefined)
})
