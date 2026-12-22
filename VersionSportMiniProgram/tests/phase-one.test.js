const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')
const env = installWxStub()
const { captured, appStub } = installMiniProgramRuntime()
const session = require('../core/session.js')
const privacy = require('../utils/privacy.js')
const { today } = require('../utils/energy.js')
const { finishAuth } = require('../utils/auth-return.js')
require('../pages/index/index.js')
require('../pages/training-plan/training-plan.js')
require('../pages/exercise/exercise.js')
require('../pages/coach/coach.js')
const page = i => ({
  ...captured.pages[i], data: structuredClone(captured.pages[i].data),
  setData(data, done) { Object.assign(this.data, data); if (done) done() }
})
const tap = dataset => ({ currentTarget: { dataset } })
const plan = {
  id: 23, user_id: 7, plan_date: today(), status: 'pending', title: '肩部训练',
  items: [{ exercise_type: 'shoulder_press', total_duration_seconds: 120 }],
  total_duration_seconds: 120,
  matching_records: [
    { id: 10, exercise_name: '肩上推举', exercise_type: 'shoulder_press', duration_seconds: 40, created_at: today() + 'T12:30:04' },
    { id: 11, exercise_name: '肩上推举', exercise_type: 'shoulder_press', duration_seconds: 45, created_at: today() + 'T12:35:00' }
  ]
}
let responses, requests
beforeEach(() => {
  env.storage.data.clear()
  session.clear()
  appStub.isLoggedIn = session.isLoggedIn
  appStub.globalData.userId = 7
  appStub.globalData.userInfo = session.set({ id: 7, username: '小周' }, { token: 'session-7' })
  appStub.coachConversation = null
  for (const calls of Object.values(env.calls)) calls.length = 0
  global.getCurrentPages = () => [{ route: 'pages/index/index' }]
  requests = []
  responses = {
    '/training-plans/home': { plans: [plan] },
    '/training-plans/complete': { success: true },
    '/energy/day': { meals: [], intake_kcal: 0, exercise_kcal: null, missing_record_weight: true },
    '/checkins/today': { summary: { count: 1, duration_minutes: 3, avg_score: null } },
    '/ai/coach/chat': { success: true, answer: '动作指南', reply_source: 'guide' }
  }
  env.wx.request = options => {
    const url = new URL(options.url).pathname
    requests.push({ url, data: options.data })
    const data = responses[url]
    options.success({ statusCode: data ? 200 : 503, data })
  }
})

test('首页首个待完成计划直达对应动作，未记录、未评分不冒充零值', async () => {
  const home = page(0)
  await home.onShow()
  assert.equal(home.data.remaining, 1)
  assert.equal(home.data.energy.intake, null)
  assert.equal(home.data.energy.burn, null)
  assert.equal(home.data.stats.score, '—')
  home.goToExercise()
  assert.equal(appStub.globalData.currentExercise, 'shoulder_press')
  assert.equal(env.calls.navigations.at(-1).opts.url, '/pages/exercise/exercise')
})

test('已记零千卡和实测零分保留，餐次去重，部分接口失败可重试', async () => {
  const home = page(0)
  responses['/training-plans/home'] = null
  responses['/energy/day'].meals = [{ meal_type: 'lunch' }, { meal_type: 'lunch' }]
  responses['/checkins/today'].summary.avg_score = 0
  await home.reload()
  assert.equal(home.data.planError, true)
  assert.equal(home.data.energy.intake, 0)
  assert.equal(home.data.energy.count, 1)
  assert.equal(home.data.stats.score, 0)
  responses['/training-plans/home'] = { plans: [{ ...plan, status: 'completed' }] }
  await home.reload()
  assert.equal(home.data.plansDone, true)
  assert.equal(home.data.planError, false)
})

test('退出登录清空首页，访客无数据请求，餐次意图可恢复', async () => {
  const home = page(0)
  await home.reload()
  session.clear()
  requests.length = 0
  await home.onShow()
  assert.equal(requests.length, 0)
  assert.equal(home.data.energy, null)
  assert.equal(home.data.plan, null)
  assert.equal(home.data.stats, null)
  home.addMeal(tap({ type: 'lunch' }))
  assert.equal(env.calls.navigations.at(-1).opts.url, '/pages/login/login?returnTo=lunch')
  finishAuth('lunch')
  assert.equal(env.calls.navigations.at(-1).opts.url, '/pages/energy/meal?type=lunch')
})

test('切换账号时旧请求不得写回首页', async () => {
  const pending = []
  env.wx.request = opts => pending.push(opts)
  const home = page(0)
  const previous = home.reload()
  session.set({ id: 8 }, { token: 'session-8' })
  for (const req of pending) req.success({ statusCode: 200, data: responses[new URL(req.url).pathname] })
  await previous
  assert.equal(home.data.plan, null)
  assert.equal(home.data.energy, null)
  assert.equal(home.data.stats, null)
})

async function completion() {
  const p = page(1)
  p.viewerToken = session.getToken()
  p.setData({ currentUser: session.getUser() })
  await p.loadPlanHome()
  p.completePlan(tap({ planId: plan.id }))
  return p
}

test('计划只关联用户勾选的实练，对已覆盖动作不补记时长', async () => {
  const p = await completion()
  p.chooseRecord(tap({ id: 10 }))
  assert.match(p.data.completion.extra, /不增加时长/)
  await p.confirmCompletion()
  assert.deepEqual(requests.find(r => r.url.endsWith('/complete')).data, { plan_id: 23, record_ids: [10] })
})

test('相同动作另记一场须再次确认；有新匹配时不静默补记', async () => {
  const p = await completion()
  const cancel = p.confirmCompletion()
  env.calls.modals.at(-1).success({ confirm: false })
  await cancel
  assert.equal(requests.some(r => r.url.endsWith('/complete')), false)
  const ok = p.confirmCompletion()
  env.calls.modals.at(-1).success({ confirm: true })
  await ok
  assert.deepEqual(requests.at(-2).data.record_ids, [])
  responses['/training-plans/home'] = { plans: [{ ...plan, matching_records: [] }] }
  const q = await completion()
  await q.confirmCompletion()
  assert.deepEqual(requests.at(-2).data, { plan_id: 23 })
})

test('未同意或切号时不上传；只在单独授权后允许云端点评', async () => {
  const p = page(2)
  p.onShow()
  global.getCurrentPages = () => [p]
  p.setData({ showUploadModal: true, uploadedFile: { tempFilePath: 'synthetic.jpg' }, uploadType: 'image' })
  const first = p.confirmUpload()
  env.calls.modals.at(-1).success({ confirm: false })
  await first
  assert.equal(env.calls.uploads.length, 0)
  const uploads = []
  env.wx.uploadFile = opts => {
    uploads.push(opts.url)
    opts.success({ statusCode: 200, data: '{"success":false}' })
  }
  privacy.setConsent('upload', true)
  await p.confirmUpload()
  assert.doesNotMatch(uploads[0], /allow_cloud/)
  privacy.setConsent('cloud', true)
  await p.confirmUpload()
  assert.match(uploads[1], /allow_cloud=true/)
  session.set({ id: 8 }, { token: 'other' })
  await p.confirmUpload()
  assert.equal(uploads.length, 2)
})

test('无有效动作的视频上传失败也提示质量原因和调整方式', async () => {
  const p = page(2)
  p.onShow()
  global.getCurrentPages = () => [p]
  p.setData({ showUploadModal: true, uploadedFile: { tempFilePath: 'synthetic.mp4' }, uploadType: 'video' })
  privacy.setConsent('upload', true)
  env.wx.uploadFile = opts => opts.success({ statusCode: 400, data: {
    success: false, error: '未完成', result_quality: { status: 'unavailable', reasons: ['no_complete_motion'] }
  } })
  await p.confirmUpload()
  assert.match(env.calls.modals.at(-1).content, /完整动作.*重录/)
})

test('教练对话每次读取当前授权，不附带昵称或个人资料', async () => {
  const p = page(3)
  await p.onShow()
  for (const value of [false, true, false]) {
    privacy.setConsent('cloud', value)
    await p.submitQuestion('如何深蹲', 'text')
    assert.equal(requests.at(-1).data.allow_cloud, value)
    assert.equal(requests.at(-1).data.user_profile, undefined)
  }
})

test('营养查询结果留在会话展示中，不作为后续模型对话的上下文', async () => {
  const p = page(3)
  await p.onShow()
  const question = '今天记录了多少蛋白质和碳水？'
  const answer = '按今天保存的记录汇总，蛋白质 34.7 克。'
  responses['/ai/coach/chat'] = { success: true, answer, reply_source: 'records' }
  await p.submitQuestion(question, 'text')
  assert.equal(p.data.messages.at(-1).sourceLabel, '我的记录')
  privacy.setConsent('cloud', true)
  await p.submitQuestion('那昨天呢？', 'text')
  assert.deepEqual(requests.at(-1).data.history, [{ role: 'user', content: question }])
  assert.equal(p.data.messages[1].content, answer)
})
