const { beforeEach, test } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')
const { calls } = installWxStub()
const { captured, appStub } = installMiniProgramRuntime()
const session = require('../core/session.js')
require('../pages/vip/vip.js')
const user = { id: 7, role: 'normal', coin_balance: 30 }
const offer = {
  success: true, user, vip_open_cost: 120, missing_coins: 90,
  benefits: [{ title: '每周减脂报告' }, { title: '其他权益' }]
}
const eligible = { ...offer, user: { ...user, coin_balance: 130 }, can_activate: true, missing_coins: 0 }
const reply = (data, statusCode = 200) => calls.requests.at(-1).success({ data, statusCode })
const tick = () => new Promise(resolve => setImmediate(resolve))
let page

beforeEach(() => {
  for (const list of Object.values(calls)) list.length = 0
  session.set(user, { token: 'test-token' })
  appStub.isLoggedIn = session.isLoggedIn
  appStub.globalData.userId = user.id
  appStub.applyUserSession = profile => session.set(profile)
  const vip = captured.pages[0]
  page = { ...vip, data: structuredClone(vip.data), setData(patch) { Object.assign(this.data, patch) } }
})

async function show(data) {
  const loading = page.onShow()
  reply(data)
  await loading
}

test('会员中心使用服务端价格、金币差额和权益顺序，金币不足时可回首页签到', async () => {
  await show(offer)
  assert.equal(page.data.progress, 25)
  assert.equal(page.data.missingCoins, 90)
  assert.deepEqual(page.data.benefits.map(item => item.icon), ['history', 'badge'])
  await page.handleActivate()
  assert.equal(calls.modals.length, 0)
  page.openHome()
  assert.equal(calls.navigations.at(-1).opts.url, '/pages/index/index')
})

test('确认前不扣金币，重复点击只提交一次，开通后读取新余额和会员状态', async () => {
  await show(eligible)
  const pending = page.handleActivate()
  await page.handleActivate()
  assert.equal(calls.requests.length, 1)
  assert.equal(calls.modals.length, 1)
  assert.match(calls.modals[0].content, /120 金币/)
  calls.modals[0].success({ confirm: true })
  await tick()
  assert.equal(new URL(calls.requests.at(-1).url).pathname, '/vip/activate')
  assert.deepEqual(calls.requests.at(-1).data, { user_id: 7 })
  const member = { ...user, role: 'vip', coin_balance: 10 }
  reply({ success: true, user: member })
  await tick()
  reply({ ...offer, already_vip: true, user: member })
  await pending
  assert.equal(page.data.alreadyVip, true)
  assert.equal(page.data.coinBalance, 10)
  assert.equal(page.data.activating, false)
  assert.equal(calls.requests.length, 3)
})

test('会员状态读取失败隐藏旧余额和开通入口，重试可恢复', async () => {
  await show(eligible)
  const loading = page.loadOverview()
  reply({ message: '暂时无法读取' }, 503)
  await loading
  assert.equal(page.data.error, '暂时无法读取')
  assert.equal(page.data.user, null)
  assert.equal(page.data.canActivate, false)
  await show(offer)
  assert.equal(page.data.error, '')
  assert.equal(page.data.coinBalance, 30)
})

test('取消开通或确认期间换号，均不发开通请求', async () => {
  await show(eligible)
  const cancelled = page.handleActivate()
  calls.modals[0].success({ confirm: false })
  await cancelled
  const changed = page.handleActivate()
  session.set({ id: 8 }, { token: 'other' })
  calls.modals[1].success({ confirm: true })
  await changed
  assert.equal(calls.requests.length, 1)
})
