const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')

const { calls } = installWxStub()
const { captured } = installMiniProgramRuntime()
const session = require('../core/session.js')
const { shiftDay } = require('../utils/energy.js')
require('../pages/slim-plan/slim-plan.js')
require('../pages/weekly-report/weekly-report.js')

const page = i => ({
  ...captured.pages[i], data: structuredClone(captured.pages[i].data),
  setData(data, done) { Object.assign(this.data, data); if (done) done() }
})
const req = () => calls.requests.at(-1)
const reply = (data, statusCode = 200, target = req()) => target.success({ statusCode, data })
const flush = () => new Promise(resolve => setImmediate(resolve))
const path = () => new URL(req().url).pathname + new URL(req().url).search
const nav = () => calls.navigations.at(-1).opts.url
const tap = (key, index) => ({ currentTarget: { dataset: { key, index } } })
const granted = { success: true, already_vip: true }
const key = 'a'.repeat(64)
const monday = '2026-12-28'
const preview = {
  success: true, preview_key: key, training_count: 2, start_date: monday, end_date: '2027-01-03',
  days: Array.from({ length: 7 }, (_, i) => ({
    date: shiftDay(monday, i), kind: i === 0 ? 'occupied' : [2, 5].includes(i) ? 'training' : 'rest',
    title: '全身训练', elapsed_seconds: 85, total_duration_seconds: 60,
    items: [{ exercise_name: '深蹲', sets: [{ duration_seconds: 30 }, { duration_seconds: 30 }] }]
  }))
}
const report = {
  success: true, start_date: monday, end_date: '2027-01-03', through_date: '2026-12-30',
  sessions: 2, active_days: 2, duration_seconds: 121.5, exercise_kcal: null, plans_total: 3, plans_completed: 2,
  meal_days: 1, intake_kcal: '0.00', weight: { count: 2, first: '70.0', last: '69.5', delta: '-0.5' },
  waist: { count: 1, first: 81.2, last: 81.2, delta: null }, highlights: ['记录仅供参考'],
  days: [30, 0, 91.5].map((duration_seconds, i) => ({
    date: shiftDay(monday, i), duration_seconds, sessions: i === 1 ? 0 : 1, has_meals: i === 0
  }))
}

let plan, weekly
beforeEach(() => {
  for (const list of Object.values(calls)) list.length = 0
  session.set({ id: 7, role: 'vip' }, { token: 'mock-session' })
  plan = page(0)
  weekly = page(1)
})

async function showPreview() {
  const show = plan.onShow()
  reply(granted)
  await show
  const work = plan.generate()
  reply(preview)
  await work
}

async function showReport() {
  const show = weekly.onShow()
  reply(granted)
  await flush()
  assert.equal(path(), '/vip/weekly-report?offset=0')
  reply(report)
  await show
}

test('游客不发请求，服务端无权益时不采信本地 VIP，开通返回后核验', async () => {
  session.clear()
  await plan.onShow()
  await weekly.onShow()
  assert.equal(calls.requests.length, 0)
  assert.equal(weekly.data.access, 'guest')
  plan.openLogin()
  assert.equal(nav(), '/pages/login/login')
  session.set({ id: 7, role: 'vip' }, { token: 'mock' })
  for (const view of [plan, weekly]) {
    const pending = view.onShow()
    assert.equal(path(), '/vip/overview?user_id=7')
    reply({ success: true, already_vip: false })
    await pending
    assert.equal(view.data.access, 'locked')
  }
  await plan.generate()
  await weekly.previous()
  assert.equal(calls.requests.length, 2)
  weekly.openVip()
  assert.equal(nav(), '/pages/vip/vip')
  weekly.onHide()
  await showReport()
  assert.equal(weekly.data.access, 'vip')
})

test('会员接口失败可重试，切换账号时未完成的权益请求失效', async () => {
  const show = weekly.onShow()
  reply({ detail: '暂时失败' }, 503)
  await show
  assert.equal(weekly.data.access, 'error')
  const retry = weekly.retryAccess()
  session.set({ id: 8 }, { token: 'another' })
  reply(granted)
  await retry
  assert.equal(weekly.data.report, null)
  assert.equal(calls.requests.length, 2)
})

test('偏好按预期类型提交，预览保留原训练、休息及每组时长，调整后旧预览失效', async () => {
  const show = plan.onShow()
  reply(granted)
  await show
  plan.selectOption(tap('goal', 2))
  plan.selectOption(tap('level', 1))
  plan.selectOption(tap('minutes', '2'))
  plan.setImpact({ detail: { value: false } })
  const work = plan.generate()
  plan.selectOption(tap('days_per_week', 0))
  await plan.generate()
  assert.equal(calls.requests.length, 2)
  assert.equal(path(), '/vip/slim-plan/preview')
  assert.equal(req().method, 'POST')
  assert.equal(req().header.Authorization, 'Bearer mock-session')
  assert.deepEqual(req().data, { goal: 'cardio', level: 'regular', minutes: 12, days_per_week: 3, low_impact: false })
  reply(preview)
  await work
  const schedule = plan.data.preview
  assert.equal(schedule.occupied, 1)
  assert.equal(schedule.added, 2)
  assert.equal(schedule.days[1].title, '休息日')
  assert.match(schedule.days[2].moves[0], /深蹲.*2 组 × 30 秒/)
  assert.equal(schedule.days[2].elapsed, '1 分 25 秒')
  plan.edit()
  await plan.save()
  assert.equal(calls.modals.length, 0)
  assert.equal(plan.data.choices.goal, 'cardio')
})

test('预览不完整、已排满或服务端撤销会员时均无法添加', async () => {
  await showPreview()
  plan.edit()
  const broken = plan.generate()
  reply({ ...preview, days: preview.days.slice(1) })
  await broken
  assert.ok(plan.data.error)
  await plan.save()
  const full = plan.generate()
  reply({ ...preview, training_count: 0, days: preview.days.map(row => ({ ...row, kind: 'occupied' })) })
  await full
  assert.equal(plan.data.preview.added, 0)
  await plan.save()
  assert.equal(calls.modals.length, 0)
  plan.edit()
  const denied = plan.generate()
  reply({}, 403)
  await denied
  assert.equal(plan.data.access, 'locked')
  assert.equal(plan.data.preview, null)
})

test('添加前需明确确认，阻止重复提交，只传偏好和预览凭据，成功返回我的计划', async () => {
  await showPreview()
  const cancel = plan.save()
  await plan.save()
  assert.equal(calls.modals.length, 1)
  calls.modals.at(-1).success({ confirm: false })
  await cancel
  assert.equal(calls.requests.length, 2)
  const save = plan.save()
  calls.modals.at(-1).success({ confirm: true })
  await flush()
  await plan.save()
  assert.equal(path(), '/vip/slim-plan/save')
  assert.equal(req().method, 'POST')
  assert.deepEqual(req().data, { ...plan.data.choices, preview_key: key })
  reply({ success: true, plan_ids: [123, 124] })
  await save
  assert.equal(plan.data.preview, null)
  assert.equal(plan.data.saved, 2)
  assert.equal(nav(), '/pages/training-plan/training-plan?tab=plans')
})

test('保存时日期冲突要求重新预览，服务异常核对已有计划，403 不泄露预览', async () => {
  for (const code of [409, 503, 403]) {
    await showPreview()
    const work = plan.save()
    calls.modals.at(-1).success({ confirm: true })
    await flush()
    reply({}, code)
    await work
    assert.equal(plan.data.preview, null)
    if (code === 409) assert.match(plan.data.error, /重新预览/)
    if (code === 503) assert.equal(plan.data.checkPlans, true)
    if (code === 403) assert.equal(plan.data.access, 'locked')
  }
  await showPreview()
  assert.ok(plan.data.preview)
  assert.equal(calls.navigations.length, 0)
})

test('确认时换号或页面隐藏均不提交，后台返回等同会话已发出的保存完成', async () => {
  for (const change of [() => plan.onHide(), () => session.set({ id: 8 }, { token: 'new' })]) {
    await showPreview()
    const work = plan.save()
    change()
    calls.modals.at(-1).success({ confirm: true })
    await work
    assert.equal(plan.data.preview, null)
    assert.equal(calls.requests.filter(r => r.url.endsWith('/save')).length, 0)
  }
  await showPreview()
  const saving = plan.save()
  calls.modals.at(-1).success({ confirm: true })
  await flush()
  const pending = req()
  plan.onHide()
  const back = plan.onShow()
  reply(granted)
  await flush()
  assert.equal(plan.data.busy, true)
  reply({ success: true, plan_ids: [2, 3] }, 200, pending)
  await Promise.all([saving, back])
  assert.equal(plan.data.saved, 2)
  assert.equal(calls.navigations.length, 1)
})

test('周报按周覆盖跨年日期，未来日期、未计消耗、零摄入和不足两次测量分别显示', async () => {
  await showReport()
  const summary = weekly.data.report
  assert.equal(summary.range, '2026.12.28 – 2027.01.03')
  assert.equal(summary.days.length, 7)
  assert.deepEqual(summary.days.map(day => day.minutes), ['<1', 0, 2, '—', '—', '—', '—'])
  assert.equal(summary.progress, 67)
  assert.equal(summary.intake, '0 千卡')
  assert.equal(summary.burn, '缺少训练时体重')
  assert.equal(summary.metrics[0].change, '-0.5 kg')
  assert.equal(summary.metrics[1].change, '仅 1 次')
  weekly.measure()
  assert.equal(nav(), '/pages/measurements/measurements')
})

test('已记零消耗、未记餐、未测量及持平有区别，残缺周报不会补零', async () => {
  await showReport()
  const reload = weekly.retryReport()
  reply({
    ...report, exercise_kcal: 0, meal_days: 0, intake_kcal: null,
    weight: { count: 0 }, waist: { count: 2, first: 81, last: 81, delta: 0 }
  })
  await reload
  const summary = weekly.data.report
  assert.equal(summary.burn, '约 0 千卡')
  assert.equal(summary.intake, '未记录')
  assert.equal(summary.metrics[0].value, '未记录')
  assert.equal(summary.metrics[1].change, '持平')
  const broken = weekly.retryReport()
  reply({ ...report, days: [] })
  await broken
  assert.equal(weekly.data.report, null)
  assert.ok(weekly.data.error)
})

test('周报日期边界和旧响应隔离，隐藏或服务端降级立即清除报告', async () => {
  await showReport()
  await weekly.next()
  await weekly.loadWeek(-53)
  assert.equal(calls.requests.length, 2)
  const older = weekly.previous()
  const slow = req()
  assert.equal(path(), '/vip/weekly-report?offset=-1')
  const newest = weekly.thisWeek()
  reply(report)
  await newest
  reply({ ...report, duration_seconds: 999 }, 200, slow)
  await older
  assert.equal(weekly.data.report.duration, '2 分 2 秒')
  const oldest = weekly.loadWeek(-52)
  await weekly.previous()
  assert.equal(path(), '/vip/weekly-report?offset=-52')
  reply({}, 403)
  await oldest
  assert.equal(weekly.data.report, null)
  assert.equal(weekly.data.access, 'locked')
  await showReport()
  weekly.onHide()
  assert.equal(weekly.data.report, null)
})
