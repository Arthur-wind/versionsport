const { resolveMediaUrl } = require('../../utils/media.js')
const { reviewAdminCoachApplication } = require('../../services/admin.js')
const { buildMaterialSections } = require('../../utils/coach-materials.js')
const {
  loginTypeLabel: resolveLoginTypeText,
  roleLabel: resolveRoleText
} = require('../../utils/labels.js')
const { requireAdmin } = require('../../core/auth-guard.js')

Page({
  data: {
    loading: true,
    submitting: false,
    currentUser: null,
    application: {},
    applicant: {},
    basicInfo: {},
    materialSections: [],
    heroBadges: [],
    userInfoItems: []
  },

  onLoad() {
    this.bootstrap()
  },

  async bootstrap() {
    const app = getApp()
    const user = await requireAdmin('只有管理员可以查看申请详情。')
    if (!user) return

    this.setData({ currentUser: user })

    // 从 globalData 读取暂存的申请数据
    const application = app.globalData.pendingCoachApplication || null
    if (!application) {
      wx.showToast({ title: '申请数据不存在', icon: 'none' })
      setTimeout(() => wx.navigateBack({ delta: 1 }), 300)
      return
    }

    // 清理暂存数据
    app.globalData.pendingCoachApplication = null

    this.renderApplication(application)
  },

  renderApplication(application) {
    const applicant = application.applicant || {}
    const basicInfo = application.basic_info || {}
    const materials = application.materials || {}
    const role = applicant.role || 'normal'

    const metaLine = [
      applicant.gender || '保密',
      applicant.age ? `${applicant.age}岁` : '--岁',
      applicant.height_cm ? `${applicant.height_cm}cm` : '--cm',
      applicant.weight_kg ? `${Number(applicant.weight_kg)}kg` : '--kg'
    ].join(' / ')

    const contactLine = [
      applicant.phone || '未填写手机号',
      applicant.email || '未填写邮箱',
      resolveLoginTypeText(applicant.login_type)
    ].join(' / ')

    const heroBadges = []
    if (role === 'coach') {
      heroBadges.push({ text: applicant.coach_status_text || '空闲', type: 'success' })
    }
    heroBadges.push({ text: `${Number(applicant.coin_balance || 0)} 金币`, type: 'muted' })

    const userInfoItems = [
      { label: '身份', value: applicant.role_name || resolveRoleText(role) },
      { label: '登录方式', value: resolveLoginTypeText(applicant.login_type) },
      { label: '手机号', value: applicant.phone || '未填写' },
      { label: '邮箱', value: applicant.email || '未填写' },
      { label: '性别', value: applicant.gender || '保密' },
      { label: '年龄', value: applicant.age ? `${applicant.age}岁` : '未填写' },
      { label: '身高', value: applicant.height_cm ? `${applicant.height_cm}cm` : '未填写' },
      { label: '体重', value: applicant.weight_kg ? `${Number(applicant.weight_kg)}kg` : '未填写' },
      { label: '会员状态', value: applicant.vip_opened_at ? `已开通 (${applicant.vip_opened_at})` : '未开通' },
      { label: '注册时间', value: applicant.created_at || '--' }
    ]

    this.setData({
      loading: false,
      application,
      applicant: {
        ...applicant,
        avatarUrl: applicant.avatar_url ? resolveMediaUrl(applicant.avatar_url) : '/images/icons/default.png',
        roleText: resolveRoleText(role),
        metaLine,
        contactLine
      },
      basicInfo,
      materialSections: buildMaterialSections(materials),
      heroBadges,
      userInfoItems
    })
  },

  approveApplication() {
    this.reviewApplication('approve', '确认通过该教练申请吗？', '管理员审核通过')
  },

  rejectApplication() {
    this.reviewApplication('reject', '确认驳回该教练申请吗？', '管理员审核未通过')
  },

  async reviewApplication(action, confirmMessage, reviewNote) {
    if (this.data.submitting) return

    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: action === 'approve' ? '通过申请' : '驳回申请',
        content: confirmMessage,
        success: (res) => resolve(!!res.confirm),
        fail: () => resolve(false)
      })
    })
    if (!confirmed) return

    this.setData({ submitting: true })
    try {
      const response = await reviewAdminCoachApplication({
        admin_user_id: Number((this.data.currentUser && this.data.currentUser.id) || 0),
        application_id: Number(this.data.application.id || 0),
        action,
        review_note: reviewNote
      })
      wx.showToast({ title: response.message || '处理成功', icon: 'success' })
      setTimeout(() => wx.navigateBack({ delta: 1 }), 500)
    } catch (error) {
      wx.showToast({ title: (error && error.message) || '处理失败', icon: 'none' })
      this.setData({ submitting: false })
    }
  },

  previewMaterialImages(e) {
    const sectionIndex = Number(e.currentTarget.dataset.sectionIndex)
    const imageIndex = Number(e.currentTarget.dataset.imageIndex)
    const section = (this.data.materialSections || [])[sectionIndex]
    if (!section || !section.urls || !section.urls.length) return
    const current = section.urls[imageIndex] || section.urls[0]
    wx.previewImage({ current, urls: section.urls })
  }
})
