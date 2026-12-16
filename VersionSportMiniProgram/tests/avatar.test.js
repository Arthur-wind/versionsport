const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { installWxStub } = require('./helpers/wx-env.js')
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')

const OLD = '/static/uploads/avatars/old.jpg'
const NEW = '/static/uploads/avatars/new.jpg'
const LOCAL = 'wxfile://tmp/new.jpg'
const COACH = { id: 9, username: '教练', avatar_url: OLD }
const EXTERNAL = 'https://example.org/avatar.jpg'

let user, updateResult, uploadResult
const env = installWxStub({
  onRequest({ url, data, success }) {
    switch (new URL(url).pathname) {
      case '/user/profile/update':
        if (updateResult) return success(updateResult)
        user = { ...user, ...data }
        return success({ statusCode: 200, data: { success: true, user } })
      case '/user/profile':
        return success({ statusCode: 200, data: { success: true, user } })
      case '/coach/cards':
        return success({ statusCode: 200, data: { cards: [
          COACH, { id: 10, avatar_url: EXTERNAL }, { id: 11, avatar_url: '' }
        ] } })
      case '/coach/binding/status':
        return success({ statusCode: 200, data: { active_binding: { target_user: COACH } } })
      case '/coach/detail':
        return success({ statusCode: 200, data: { coach: COACH } })
      default:
        throw new Error('意外请求 ' + url)
    }
  },
  onUpload({ success }) {
    if (uploadResult) return success(uploadResult)
    user = { ...user, avatar_url: NEW }
    success({ statusCode: 200, data: JSON.stringify({ success: true, user }) })
  }
})
env.wx.chooseImage = ({ success }) => success({ tempFilePaths: [LOCAL] })

const { captured } = installMiniProgramRuntime()
const { API_BASE } = require('../utils/config.js')
require('../app.js')
const app = captured.apps[0]
global.getApp = () => app
app.onLaunch()

function createPage(name) {
  const file = require.resolve('../pages/' + name + '/' + name + '.js')
  delete require.cache[file]
  require(file)
  const definition = captured.pages.at(-1)
  return { ...definition, setData(patch) { Object.assign(this.data, patch) } }
}

beforeEach(() => {
  for (const calls of Object.values(env.calls)) calls.length = 0
  updateResult = uploadResult = null
  user = { id: 7, username: '用户', avatar_url: OLD }
  app.applyUserSession(user, { token: 'test-token' })
})

async function saveProfile(changeAvatar = true) {
  const page = createPage('profile-edit')
  await page.loadProfile()
  page.onUsernameInput({ detail: { value: '新昵称' } })
  if (changeAvatar) {
    page.chooseAvatar()
    assert.equal(page.data.avatarPreviewPath, LOCAL)
  }
  await page.saveProfile()
  const update = env.calls.requests.find(call => call.url.includes('/user/profile/update'))
  assert.equal(Object.hasOwn(update.data, 'avatar_url'), false)
  assert.equal(app.globalData.userInfo.username, '新昵称')
  return page
}

test('更换头像被拒绝时保留原头像和已保存的资料', async () => {
  uploadResult = { statusCode: 422, data: JSON.stringify({ error: '图片过大' }) }
  const page = await saveProfile()
  assert.equal(user.avatar_url, OLD)
  assert.equal(page.data.avatarPreviewPath, API_BASE + OLD)
  assert.equal(app.globalData.avatarUrl, API_BASE + OLD)
  assert.equal(env.storage.get('versionsportSession').user.avatar_url, OLD)
  assert.match(env.calls.modals[0].content, /图片过大/)
})

test('上传响应未包含有效头像时保留原头像并提示失败', async () => {
  uploadResult = { statusCode: 200, data: { success: false, message: '头像未保存' } }
  const page = await saveProfile()
  assert.equal(page.data.avatarPreviewPath, API_BASE + OLD)
  assert.equal(env.calls.modals.length, 1)
  assert.equal(env.calls.toasts.length, 0)
})

test('新头像上传成功后同步更新预览、会话和缓存', async () => {
  const page = await saveProfile()
  assert.equal(env.calls.uploads.length, 1)
  assert.equal(env.calls.uploads[0].filePath, LOCAL)
  assert.equal(env.calls.uploads[0].name, 'avatar')
  assert.equal(page.data.avatarPreviewPath, API_BASE + NEW)
  assert.equal(app.globalData.avatarUrl, API_BASE + NEW)
  assert.equal(env.storage.get('versionsportSession').user.avatar_url, NEW)
  assert.equal(env.calls.modals.length, 0)
})

test('仅修改资料时不写入头像、不发上传请求', async () => {
  const page = await saveProfile(false)
  assert.equal(env.calls.uploads.length, 0)
  assert.equal(page.data.avatarPreviewPath, API_BASE + OLD)
})

async function editAvatar() {
  const page = createPage('profile-edit')
  await page.loadProfile()
  page.chooseAvatar()
  return page
}

test('保存资料后换号，不用新账号的凭证上传旧头像或操作新页面', async () => {
  const page = await editAvatar()
  const pending = page.saveProfile()
  assert.match(env.calls.requests.at(-1).url, /profile\/update/)
  app.applyUserSession({ id: 8, username: '另一账号' }, { token: 'next' })
  await pending
  await page.saveProfile()
  assert.equal(env.calls.requests.length, 2)
  assert.equal(env.calls.uploads.length, 0)
  assert.equal(app.globalData.userInfo.username, '另一账号')
  assert.equal(env.calls.toasts.length + env.calls.modals.length + env.calls.navigations.length, 0)
})

test('头像上传期间同一账号重新登录，旧响应不覆盖新资料', async () => {
  const page = await editAvatar()
  const pending = page.saveProfile()
  await Promise.resolve()
  assert.equal(env.calls.uploads.length, 1)
  app.applyUserSession({ id: 7, username: '重新登录', avatar_url: EXTERNAL }, { token: 'renewed' })
  await pending
  assert.equal(app.globalData.userInfo.username, '重新登录')
  assert.equal(app.globalData.avatarUrl, EXTERNAL)
  assert.equal(env.storage.get('versionsportSession').user.avatar_url, EXTERNAL)
  assert.equal(env.calls.toasts.length + env.calls.modals.length, 0)
})

test('头像上传返回 401 只触发统一登录跳转，不再提示资料已保存', async () => {
  const page = await editAvatar()
  uploadResult = { statusCode: 401, data: JSON.stringify({ message: '登录过期' }) }
  await page.saveProfile()
  assert.equal(app.isLoggedIn(), false)
  assert.equal(env.calls.modals.length + env.calls.toasts.length, 0)
  assert.equal(env.calls.navigations.length, 1)
  assert.equal(env.calls.navigations[0].opts.url, '/pages/login/login?reason=expired')
})

test('资料更新时 401 不继续上传头像，也不重复显示错误', async () => {
  const page = await editAvatar()
  updateResult = { statusCode: 401, data: { message: '登录过期' } }
  await page.saveProfile()
  assert.equal(app.isLoggedIn(), false)
  assert.equal(env.calls.uploads.length, 0)
  assert.equal(env.calls.modals.length + env.calls.toasts.length, 0)
  assert.equal(env.calls.navigations.length, 1)
  assert.equal(env.calls.navigations[0].type, 'reLaunch')
})

test('保存成功后延迟返回前换号，旧回调不能关闭新账号的页面', async () => {
  const schedule = global.setTimeout
  let returnToProfile
  try {
    global.setTimeout = callback => { returnToProfile = callback }
    await saveProfile()
  } finally {
    global.setTimeout = schedule
  }
  app.applyUserSession({ id: 8 }, { token: 'next' })
  returnToProfile()
  assert.equal(env.calls.navigations.length, 0)
})

test('头像上传失败弹窗关闭前换号，旧弹窗不能使新账号返回上一页', async () => {
  uploadResult = { statusCode: 422, data: { message: '上传失败' } }
  await saveProfile()
  app.applyUserSession({ id: 8 }, { token: 'next' })
  env.calls.modals[0].success()
  assert.equal(env.calls.navigations.length, 0)
})

test('教练名片、已绑定教练和教练详情统一显示完整头像地址', async () => {
  const list = createPage('analysis')
  list.setData({ currentUser: user })
  await list.loadCoachCards()
  assert.deepEqual(list.data.coachCards.map(card => card.avatarUrl), [
    API_BASE + OLD, EXTERNAL, '/images/icons/default.png'
  ])
  await list.loadVipCoachState()
  assert.equal(list.data.chatTarget.avatarUrl, API_BASE + OLD)
  const detail = createPage('coach-detail')
  await detail.loadDetail(COACH.id, user.id)
  assert.equal(detail.data.coach.avatarUrl, API_BASE + OLD)
  assert.equal(COACH.avatar_url, OLD)
})
