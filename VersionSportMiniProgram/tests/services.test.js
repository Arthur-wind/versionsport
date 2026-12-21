const { installWxStub } = require('./helpers/wx-env.js')

const env = installWxStub()
const config = require('../utils/config.js')
config.debugNetwork = false

const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const session = require('../core/session.js')

const API_BASE = 'http://127.0.0.1:8001'
const SERVICE_EXPORTS = {
  auth: ['getHealth', 'wechatRegister', 'wechatLogin', 'accountRegister', 'accountLogin', 'logout', 'sendPasswordResetCode', 'confirmPasswordReset'],
  user: ['getUserProfile', 'updateUserProfile', 'uploadUserAvatar', 'sendPhoneCode', 'verifyPhone'],
  analysis: ['analyzeImage', 'analyzeVideo'],
  records: ['getExerciseHistorySummary', 'saveExerciseRecord'],
  checkins: ['getTodayCheckin', 'submitTodayCheckin', 'getCheckinCalendar'],
  training: [
    'getTrainingPlanHome',
    'createTrainingPlanTemplate',
    'toggleTrainingPlanFavorite',
    'createTrainingPlan',
    'shareCoachTrainingPlan',
    'completeTrainingPlan',
    'finishFollow'
  ],
  coach: [
    'getCoachCards',
    'getCoachBindingStatus',
    'requestCoachBinding',
    'getCoachDashboard',
    'respondCoachBinding',
    'getCoachChatMessages',
    'sendCoachChatMessage',
    'uploadCoachChatMedia',
    'requestLiveGuidance',
    'getCoachApplicationStatus',
    'submitCoachApplication',
    'uploadCoachApplicationMedia',
    'getCoachDetail'
  ],
  'ai-coach': ['coachChat'],
  energy: ['getEnergyDay', 'getEnergyWeek', 'addMeal', 'addMealBatch', 'getRecentMeals', 'updateMeal', 'deleteMeal'],
  vip: ['getVipOverview', 'activateVipMembership'],
  slim: ['previewSlimPlan', 'saveSlimPlan', 'getWeeklyReport'],
  measurements: ['getMeasurements', 'saveMeasurement', 'deleteMeasurement'],
  privacy: ['closeAccount', 'revokeCoach', 'listRecords', 'removeRecord'],
  usage: ['trackAppUsage'],
  admin: [
    'getAdminOverview',
    'getAdminUserDetail',
    'getAdminUsers',
    'updateAdminUserRole',
    'getAdminCoachApplications',
    'reviewAdminCoachApplication'
  ]
}

beforeEach(() => {
  session.clear()
  session.set({ id: 7, username: '测试用户' }, { token: 'token-abc' })
  env.calls.requests.length = 0
  env.calls.uploads.length = 0
  env.wx.request = (opts) => {
    env.calls.requests.push(opts)
    opts.success({ statusCode: 200, data: { ok: true } })
  }
  env.wx.uploadFile = (opts) => {
    env.calls.uploads.push(opts)
    opts.success({ statusCode: 200, data: JSON.stringify({ success: true }) })
  }
})

test('所有服务模块都登记了导出清单', () => {
  const modules = fs.readdirSync(path.join(__dirname, '../services'))
    .filter(file => file.endsWith('.js'))
    .map(file => path.basename(file, '.js'))
  assert.deepEqual(Object.keys(SERVICE_EXPORTS).sort(), modules.sort())
})

test('服务层按业务域导出约定接口', () => {
  for (const [serviceName, expectedNames] of Object.entries(SERVICE_EXPORTS)) {
    const service = require(`../services/${serviceName}.js`)
    assert.deepEqual(Object.keys(service).sort(), [...expectedNames].sort(), serviceName)
  }
})

test('开放接口不携带 token', async () => {
  const auth = require('../services/auth.js')

  await auth.accountLogin({ account: 'u', password: 'p' })

  const call = env.calls.requests.at(-1)
  assert.equal(call.url, `${API_BASE}/auth/account_login`)
  assert.equal(call.method, 'POST')
  assert.equal(call.header.Authorization, undefined)
  assert.deepEqual(call.data, { account: 'u', password: 'p' })
})

test('查询接口拼接查询参数并携带会话 token', async () => {
  const userService = require('../services/user.js')
  const records = require('../services/records.js')
  const energy = require('../services/energy.js')
  const coach = require('../services/coach.js')

  await userService.getUserProfile(7)
  assert.equal(env.calls.requests.at(-1).url, `${API_BASE}/user/profile?user_id=7`)

  await records.getExerciseHistorySummary(7, 'week')
  assert.equal(env.calls.requests.at(-1).url, `${API_BASE}/exercise_records/summary?user_id=7&range_type=week`)

  await energy.getEnergyDay('2026-12-15')
  assert.equal(env.calls.requests.at(-1).url, `${API_BASE}/energy/day?date=2026-12-15`)

  await energy.getEnergyWeek('2026-12-15')
  assert.equal(env.calls.requests.at(-1).url, `${API_BASE}/energy/week?date=2026-12-15`)

  await energy.getRecentMeals()
  assert.equal(env.calls.requests.at(-1).url, `${API_BASE}/energy/meals/recent`)

  await coach.getCoachChatMessages(7, 9)
  assert.equal(env.calls.requests.at(-1).url, `${API_BASE}/coach/chat/messages?user_id=7&target_user_id=9`)

  for (const call of env.calls.requests) {
    assert.equal(call.method, 'GET')
    assert.equal(call.header.Authorization, 'Bearer token-abc')
  }
})

test('管理端查询会编码中文关键字', async () => {
  const admin = require('../services/admin.js')

  await admin.getAdminUsers(1, '张 三', 'vip')

  assert.equal(
    env.calls.requests.at(-1).url,
    `${API_BASE}/admin/app/users?user_id=1&keyword=%E5%BC%A0%20%E4%B8%89&role=vip`
  )
})

test('写接口使用正确的 HTTP 方法和请求体', async () => {
  const energy = require('../services/energy.js')

  await energy.addMeal({ meal_type: 'breakfast', calories: 300, client_record_key: 'k1' })
  let call = env.calls.requests.at(-1)
  assert.equal(call.url, `${API_BASE}/energy/meals`)
  assert.equal(call.method, 'POST')
  assert.deepEqual(call.data, { meal_type: 'breakfast', calories: 300, client_record_key: 'k1' })

  const batch = { date: '2026-12-15', meal_type: 'lunch', client_record_key: 'k2', items: [
    { food_name: '米饭', calories: 116 }, { food_name: '牛奶', calories: 54 }
  ] }
  await energy.addMealBatch(batch)
  call = env.calls.requests.at(-1)
  assert.equal(call.url, `${API_BASE}/energy/meals/batch`)
  assert.equal(call.method, 'POST')
  assert.equal(call.header.Authorization, 'Bearer token-abc')
  assert.deepEqual(call.data, batch)

  await energy.updateMeal(5, { calories: 200 })
  call = env.calls.requests.at(-1)
  assert.equal(call.url, `${API_BASE}/energy/meals/5`)
  assert.equal(call.method, 'PUT')
  assert.deepEqual(call.data, { calories: 200 })

  await energy.deleteMeal(5)
  call = env.calls.requests.at(-1)
  assert.equal(call.url, `${API_BASE}/energy/meals/5`)
  assert.equal(call.method, 'DELETE')
})

test('AI 教练接口保留较长超时', async () => {
  const { coachChat } = require('../services/ai-coach.js')

  await coachChat({ question: 'hi' })

  const call = env.calls.requests.at(-1)
  assert.equal(call.url, `${API_BASE}/ai/coach/chat`)
  assert.equal(call.method, 'POST')
  assert.equal(call.timeout, 45000)
  assert.deepEqual(call.data, { question: 'hi' })
})

test('分析上传使用对应字段名并携带分析参数', async () => {
  const { analyzeImage, analyzeVideo } = require('../services/analysis.js')

  const imageResult = await analyzeImage('/tmp/a.jpg', 'squat', 'key 1')
  assert.deepEqual(imageResult, { success: true })

  let call = env.calls.uploads.at(-1)
  assert.equal(call.url, `${API_BASE}/analyze_image?exercise_type=squat&client_record_key=key%201`)
  assert.equal(call.name, 'image')
  assert.equal(call.filePath, '/tmp/a.jpg')
  assert.equal(call.header.Authorization, 'Bearer token-abc')

  await analyzeVideo('/tmp/a.mp4', 'pushup', 'key 2')
  call = env.calls.uploads.at(-1)
  assert.equal(call.url, `${API_BASE}/analyze_video?exercise_type=pushup&client_record_key=key%202`)
  assert.equal(call.name, 'video')
  assert.equal(call.filePath, '/tmp/a.mp4')
})
