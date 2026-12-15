const { installWxStub } = require('./helpers/wx-env.js')

installWxStub()

const test = require('node:test')
const assert = require('node:assert/strict')
const labels = require('../utils/labels.js')
const { buildMaterialSections } = require('../utils/coach-materials.js')
const { coachStatus } = require('../utils/coach-status.js')
const layout = require('../utils/chat-layout.js')

const API_BASE = 'http://127.0.0.1:8001'

test('身份、登录方式和申请状态文案统一', () => {
  assert.equal(labels.roleLabel('vip'), 'VIP用户')
  assert.equal(labels.roleLabel('coach'), '教练')
  assert.equal(labels.roleLabel('admin'), '管理员')
  assert.equal(labels.roleLabel(undefined), '普通用户')
  assert.equal(labels.loginTypeLabel('wechat'), '微信登录')
  assert.equal(labels.loginTypeLabel('account'), '账号登录')
  assert.equal(labels.applicationStatusLabel('pending'), '教练申请待审核')
  assert.equal(labels.applicationStatusLabel('approved'), '教练申请已通过')
  assert.equal(labels.applicationStatusLabel('rejected'), '教练申请未通过')
  assert.equal(labels.applicationStatusLabel('unknown'), '')
})

test('教练申请材料按统一顺序整理并解析附件地址', () => {
  const sections = buildMaterialSections({
    materials: {
      national_certificates: ['/uploads/a.png'],
      cbba_note: 'CBBA 说明',
      international_certificates: ['uploads/b.png']
    }
  })

  assert.deepEqual(
    sections.map((section) => section.title),
    ['国家职业资格证书', 'CBBA 证书', '国际认证证书']
  )
  assert.equal(sections[0].urls[0], `${API_BASE}/uploads/a.png`)
  assert.equal(sections[1].urls.length, 0)
  assert.equal(sections[1].note, 'CBBA 说明')
  assert.equal(sections[2].urls[0], `${API_BASE}/uploads/b.png`)

  const direct = buildMaterialSections({ physique_photos: ['/uploads/p.png'] })
  assert.equal(direct.length, 1)
  assert.equal(direct[0].title, '训练痕迹形体照')
})

test('AI 教练额度文案随会员状态变化', () => {
  assert.equal(coachStatus(null), '聊动作，定计划')
  assert.equal(coachStatus({ ai_cloud_enabled: false }), '本地中文指导')
  assert.equal(coachStatus({ ai_cloud_enabled: true, ai_remaining: -1 }), '云端提问不限次')
  assert.equal(coachStatus({ ai_cloud_enabled: true, ai_remaining: 3 }), '云端还可提问 3 次')
})

test('聊天时间与头像展示逻辑', () => {
  const now = new Date()
  const morning = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 5)

  assert.equal(layout.messageTime(morning.getTime()), '09:05')
  assert.equal(layout.messageTime(morning.getTime(), new Date(morning.getTime() - 2 * 60000)), '')
  assert.equal(layout.messageTime('not-a-date'), '')

  const previousDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 9, 5)
  assert.equal(
    layout.messageTime(previousDay.getTime()),
    `${previousDay.getMonth() + 1}月${previousDay.getDate()}日 09:05`
  )

  global.getApp = () => ({ resolveAvatarUrl: (url) => `resolved:${url}` })
  assert.deepEqual(
    layout.avatarFor({ username: '张三', avatar_url: '/uploads/u.png' }),
    { avatarUrl: 'resolved:/uploads/u.png', initial: '张' }
  )
  assert.deepEqual(
    layout.avatarFor({ nickname: '李四', avatar_url: '/images/icons/default.png' }),
    { avatarUrl: '', initial: '李' }
  )
})
