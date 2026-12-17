const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')
const env = installWxStub()
const { captured, appStub } = installMiniProgramRuntime()
const session = require('../core/session.js')
const { today } = require('../utils/energy.js')
const { buildRoutine } = require('../utils/follow.js')
const { finishFollow } = require('../services/training.js')
require('../pages/index/index.js')
require('../pages/training-plan/training-plan.js')
require('../pages/vip/vip.js')
const page = index => ({
  ...captured.pages[index], data: structuredClone(captured.pages[index].data),
  setData(patch) { Object.assign(this.data, patch) }
})
const plan = {
  id: 5, user_id: 7, title: '自建训练', status: 'pending', plan_date: today(), total_duration_seconds: 65,
  items: [
    { exercise_type: 'squat', sets: [{ duration_seconds: 15 }, { duration_seconds: 30 }] },
    { exercise_type: 'plank', sets: [{ duration_seconds: 20 }] }
  ]
}
const requests = []
beforeEach(() => {
  requests.length = 0
  env.calls.navigations.length = 0
  session.clear()
  appStub.globalData.userId = 7
  appStub.isLoggedIn = session.isLoggedIn
  appStub.globalData.userInfo = session.set({ id: 7, username: '测试', role: 'normal' }, { token: 'current' })
  appStub.applyUserSession = user => user
  env.wx.request = options => {
    requests.push(options)
    const path = new URL(options.url).pathname
    const data = {
      '/training-plans/home': { plans: [plan] },
      '/energy/day': { meals: [] },
      '/checkins/today': { summary: { count: 0, duration_minutes: 0, avg_score: null } },
      '/training-plans/follow/finish': { success: true, follow_status: 'saved' }
    }[path]
    options.success({ statusCode: data ? 200 : 404, data })
  }
})

test('普通用户从首页和计划列表直接连续跟练，换号后旧计划入口失效', async () => {
  const home = page(0)
  await home.reload()
  home.startToday()
  const p = page(1)
  p.viewerToken = session.getToken()
  p.data.currentUser = session.getUser()
  await p.loadPlanHome()
  const event = { currentTarget: { dataset: { planId: 5 } } }
  p.startFollow(event)
  session.set({ id: 12 }, { token: 'another' })
  p.startFollow(event)
  assert.deepEqual(env.calls.navigations.map(call => call.opts.url),
    ['/pages/follow/follow?id=5', '/pages/follow/follow?id=5'])
})

test('跟练计划预估包含准备和休息，结算只传本人的计划编号和有效秒数', async () => {
  const routine = buildRoutine(plan.items)
  assert.equal(routine.active, 65)
  assert.equal(routine.total, 120)
  await finishFollow(5, routine.groups.map(g => g.seconds))
  const request = requests.at(-1)
  assert.equal(request.method, 'POST')
  assert.equal(new URL(request.url).pathname, '/training-plans/follow/finish')
  assert.deepEqual(request.data, { plan_id: 5, seconds: [15, 30, 20] })
})

test('开通页面的旧会员响应不会覆盖新账号', async () => {
  let reply
  env.wx.request = options => { reply = options.success }
  const vip = page(2)
  let applied = 0
  appStub.applyUserSession = () => { applied++ }
  const loading = vip.loadOverview()
  session.set({ id: 8 }, { token: 'next' })
  reply({ statusCode: 200, data: { already_vip: true, user: { id: 7, role: 'vip' } } })
  await loading
  assert.equal(applied, 0)
  assert.equal(vip.data.alreadyVip, false)
})
