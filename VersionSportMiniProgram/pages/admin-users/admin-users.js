const API = require('../../utils/api.js')

const ROLE_OPTIONS = [
  { label: '全部', value: '' },
  { label: '普通用户', value: 'normal' },
  { label: 'VIP用户', value: 'vip' },
  { label: '教练', value: 'coach' },
  { label: '管理员', value: 'admin' }
]

const ROLE_ACTIONS = [
  { label: '设为普通用户', value: 'normal' },
  { label: '设为VIP用户', value: 'vip' },
  { label: '设为教练', value: 'coach' }
]

function resolveRoleText(role) {
  if (role === 'vip') return 'VIP用户'
  if (role === 'coach') return '教练'
  if (role === 'admin') return '管理员'
  return '普通用户'
}

function resolveLoginTypeText(loginType) {
  if (loginType === 'wechat') return '微信登录'
  return '账号登录'
}

function resolveApplicationText(status) {
  if (status === 'pending') return '教练申请待审核'
  if (status === 'approved') return '教练申请已通过'
  if (status === 'rejected') return '教练申请未通过'
  return ''
}

function buildUserCard(user = {}) {
  const metaParts = [
    user.gender || '保密',
    user.age ? `${user.age}岁` : '--岁',
    user.height_cm ? `${user.height_cm}cm` : '--cm',
    user.weight_kg ? `${Number(user.weight_kg)}kg` : '--kg'
  ]

  const contactParts = []
  if (user.phone) contactParts.push(user.phone)
  if (user.email) contactParts.push(user.email)
  contactParts.push(resolveLoginTypeText(user.login_type))

  const badges = []
  if (user.role === 'coach' && user.coach_status_text) {
    badges.push({ text: user.coach_status_text, type: user.coach_status === 'busy' ? 'warn' : 'success' })
  }
  if (user.ai_unlimited) {
    badges.push({ text: '不限次', type: 'primary' })
  } else {
    const remaining = Math.max(0, Number(user.ai_remaining || 0))
    badges.push({ text: `剩余 ${remaining}/3`, type: remaining > 0 ? 'muted' : 'warn' })
  }
  if (user.show_coin_balance) {
    badges.push({ text: `${Number(user.coin_balance || 0)} 金币`, type: 'muted' })
  }
  const applicationText = resolveApplicationText(user.coach_application_status)
  if (applicationText) {
    badges.push({ text: applicationText, type: user.coach_application_status === 'pending' ? 'pending' : 'muted' })
  }

  return {
    ...user,
    avatarUrl: user.avatar_url ? API.resolveMediaUrl(user.avatar_url) : '/images/icons/default.png',
    roleText: user.role_name || resolveRoleText(user.role),
    metaLine: metaParts.join(' / '),
    contactLine: contactParts.join(' / '),
    badges,
    canEditRole: user.role !== 'admin',
    updatedText: user.updated_at || user.created_at || ''
  }
}

Page({
  data: {
    loading: true,
    submittingRole: false,
    currentUser: null,
    keyword: '',
    roleFilter: '',
    roleOptions: ROLE_OPTIONS,
    users: []
  },

  onLoad() {
    this.bootstrap()
  },

  onShow() {
    if (this.data.currentUser) this.loadUsers()
  },

  async bootstrap() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      setTimeout(() => wx.navigateTo({ url: '/pages/login/login' }), 250)
      return
    }

    const user = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
    if (!user || user.role !== 'admin') {
      wx.showModal({
        title: '无权限',
        content: '只有管理员可以进入用户管理页面。',
        showCancel: false,
        success: () => wx.navigateBack({ delta: 1 })
      })
      return
    }

    this.setData({ currentUser: user })
    this.loadUsers()
  },

  async loadUsers() {
    const adminId = Number((this.data.currentUser && this.data.currentUser.id) || 0)
    if (!adminId) return

    this.setData({ loading: true })
    try {
      const response = await API.getAdminUsers(adminId, String(this.data.keyword || '').trim(), this.data.roleFilter)
      const users = (response.users || []).map(buildUserCard)
      this.setData({ users })
    } catch (error) {
      wx.showToast({ title: (error && error.message) || '加载用户失败', icon: 'none' })
    } finally {
      this.setData({ loading: false })
    }
  },

  onKeywordInput(e) {
    this.setData({ keyword: String(e.detail.value || '').slice(0, 40) })
  },

  submitSearch() {
    this.loadUsers()
  },

  clearSearch() {
    this.setData({ keyword: '' }, () => this.loadUsers())
  },

  onRoleFilterTap(e) {
    const roleFilter = String(e.currentTarget.dataset.role || '')
    this.setData({ roleFilter }, () => this.loadUsers())
  },

  openUserDetail(e) {
    const userId = Number(e.currentTarget.dataset.userId || 0)
    if (!userId) return
    wx.navigateTo({ url: `/pages/admin-user-detail/admin-user-detail?target_user_id=${userId}` })
  },

  onChangeRoleTap(e) {
    const userId = Number(e.currentTarget.dataset.userId || 0)
    const user = (this.data.users || []).find((item) => Number(item.id) === userId)
    if (!user) return
    if (!user.canEditRole) {
      wx.showToast({ title: '管理员身份不可在此修改', icon: 'none' })
      return
    }

    wx.showActionSheet({
      itemList: ROLE_ACTIONS.map((item) => item.label),
      success: async (res) => {
        const action = ROLE_ACTIONS[res.tapIndex]
        if (!action) return
        if (action.value === user.role) {
          wx.showToast({ title: '当前已是该身份', icon: 'none' })
          return
        }
        await this.applyRoleChange(user, action.value)
      }
    })
  },

  async applyRoleChange(user, nextRole) {
    if (this.data.submittingRole) return

    this.setData({ submittingRole: true })
    try {
      const response = await API.updateAdminUserRole({
        admin_user_id: Number((this.data.currentUser && this.data.currentUser.id) || 0),
        target_user_id: Number(user.id || 0),
        role: nextRole
      })
      wx.showToast({ title: response.message || '身份已更新', icon: 'success' })
      await this.loadUsers()
    } catch (error) {
      wx.showToast({ title: (error && error.message) || '修改身份失败', icon: 'none' })
    } finally {
      this.setData({ submittingRole: false })
    }
  }
})