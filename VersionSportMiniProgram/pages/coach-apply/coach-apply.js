const { resolveMediaUrl } = require('../../utils/media.js')
const { getCoachApplicationStatus, submitCoachApplication, uploadCoachApplicationMedia } = require('../../services/coach.js')

const SECTION_DEFINITIONS = [
  { field: 'national_certificates', title: '国家职业资格证书', desc: '必填：健身教练国家职业资格证书', required: true, max: 3 },
  { field: 'cbba_certificates', title: 'CBBA 证书', desc: '选填：中国健美协会高级或以上证书', required: false, max: 3, noteField: 'cbba_note', noteLabel: '证书补充说明', notePlaceholder: '可补充 CBBA 证书级别、年份或证书说明', noteMax: 300 },
  { field: 'emergency_certificates', title: '急救证明', desc: '必填：红十字救护员证或 AHA 急救证', required: true, max: 3 },
  { field: 'physique_photos', title: '训练痕迹形体照', desc: '必填：近期全身形体照正面、背面、侧面各 1 张', required: true, max: 6 },
  { field: 'competition_results', title: '竞赛成绩', desc: '选填：奖牌、成绩单或比赛相关证明', required: false, max: 6, noteField: 'competition_note', noteLabel: '成绩补充说明', notePlaceholder: '可填写赛事名称、年份、组别和成绩说明', noteMax: 500 },
  { field: 'international_certificates', title: '国际认证', desc: '选填：NSCA-CPT、ACSM-CPT、ACE-CPT、NASM-CPT', required: false, max: 6, noteField: 'international_note', noteLabel: '认证补充说明', notePlaceholder: '可补充认证名称、级别、年份和说明', noteMax: 500 },
  { field: 'health_reports', title: '健康证明', desc: '必填：3 个月内体检报告或健康证明', required: true, max: 6 },
  { field: 'no_crime_records', title: '无犯罪记录证明', desc: '必填：近期无犯罪记录证明', required: true, max: 3 },
  { field: 'success_case_images', title: '成功案例', desc: '选填：可上传指导前后对比图等案例材料', required: false, max: 9, noteField: 'success_cases_note', noteLabel: '案例补充说明', notePlaceholder: '建议填写初始体测、会员目标、周期计划、饮食建议和最终对比', noteMax: 1000 }
]

function createEmptyForm() {
  return {
    national_certificates: [],
    cbba_certificates: [],
    emergency_certificates: [],
    physique_photos: [],
    competition_results: [],
    international_certificates: [],
    health_reports: [],
    no_crime_records: [],
    success_case_images: [],
    specialties: '',
    self_intro: '',
    application_note: '',
    cbba_note: '',
    competition_note: '',
    international_note: '',
    success_cases_note: ''
  }
}

function buildUploadSections(form = {}) {
  return SECTION_DEFINITIONS.map((item) => ({
    ...item,
    urls: (form[item.field] || []).map((url) => resolveMediaUrl(url)),
    noteValue: item.noteField ? String(form[item.noteField] || '') : ''
  }))
}

Page({
  data: {
    loading: true,
    submitting: false,
    blocked: false,
    blockedMessage: '',
    currentUser: null,
    application: null,
    form: createEmptyForm(),
    uploadSections: []
  },

  onLoad() {
    this.loadPage()
  },

  onShow() {
    this.loadPage()
  },

  async loadPage() {
    const app = getApp()
    if (!app.isLoggedIn || !app.isLoggedIn()) {
      wx.showToast({ title: '请先登录', icon: 'none' })
      setTimeout(() => wx.navigateTo({ url: '/pages/login/login' }), 250)
      return
    }

    this.setData({ loading: true })
    try {
      const user = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
      const response = await getCoachApplicationStatus(user.id)
      const latestUser = response.user ? (app.applyUserSession(response.user) || response.user) : user
      const role = (latestUser && latestUser.role) || 'normal'
      const blocked = role === 'coach' || role === 'admin'
      const blockedMessage = role === 'coach'
        ? '你已经是教练身份，无需再提交申请。'
        : role === 'admin'
          ? '管理员账号不可提交教练申请。'
          : ''
      const form = this.buildFormFromApplication(response.application)

      this.setData({
        loading: false,
        currentUser: latestUser,
        application: response.application || null,
        blocked,
        blockedMessage,
        form,
        uploadSections: buildUploadSections(form)
      })
    } catch (error) {
      this.setData({ loading: false })
      wx.showToast({ title: (error && error.message) || '加载失败', icon: 'none' })
    }
  },

  buildFormFromApplication(application) {
    const form = createEmptyForm()
    if (!application) return form

    const basicInfo = application.basic_info || {}
    const materials = application.materials || {}
    form.specialties = String(basicInfo.specialties || '')
    form.self_intro = String(basicInfo.self_intro || '')
    form.application_note = String(basicInfo.application_note || '')
    form.cbba_note = String(materials.cbba_note || '')
    form.competition_note = String(materials.competition_note || '')
    form.international_note = String(materials.international_note || '')
    form.success_cases_note = String(materials.success_cases_note || '')

    SECTION_DEFINITIONS.forEach((item) => {
      form[item.field] = Array.isArray(materials[item.field]) ? [...materials[item.field]] : []
    })
    return form
  },

  syncForm(nextForm) {
    this.setData({
      form: nextForm,
      uploadSections: buildUploadSections(nextForm)
    })
  },

  onInput(e) {
    const field = String(e.currentTarget.dataset.field || '')
    if (!field) return
    const value = String((e.detail && e.detail.value) || '')
    const nextForm = { ...this.data.form, [field]: value }
    this.syncForm(nextForm)
  },

  chooseSectionImages(e) {
    const field = String(e.currentTarget.dataset.field || '')
    const title = String(e.currentTarget.dataset.title || '')
    const max = Number(e.currentTarget.dataset.max || 1)
    const currentCount = ((this.data.form && this.data.form[field]) || []).length
    const remain = Math.max(0, max - currentCount)
    if (!field || remain <= 0) return

    wx.chooseImage({
      count: remain,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: async (res) => {
        const filePaths = res.tempFilePaths || []
        if (!filePaths.length) return
        await this.uploadSectionFiles(field, title, filePaths)
      }
    })
  },

  async uploadSectionFiles(field, title, filePaths) {
    const userId = Number((this.data.currentUser && this.data.currentUser.id) || 0)
    if (!userId || !Array.isArray(filePaths) || !filePaths.length) return

    wx.showLoading({ title: '上传中', mask: true })
    const nextUrls = [...(this.data.form[field] || [])]
    try {
      for (const filePath of filePaths) {
        const response = await uploadCoachApplicationMedia(userId, filePath, 'image')
        if (response && response.media_url) {
          nextUrls.push(response.media_url)
        }
      }
      const nextForm = { ...this.data.form, [field]: nextUrls }
      this.syncForm(nextForm)
      wx.showToast({ title: `${title}上传完成`, icon: 'success' })
    } catch (error) {
      wx.showToast({ title: (error && error.message) || '上传失败', icon: 'none' })
    } finally {
      wx.hideLoading()
    }
  },

  removeSectionImage(e) {
    const field = String(e.currentTarget.dataset.field || '')
    const index = Number(e.currentTarget.dataset.index)
    const current = [...((this.data.form && this.data.form[field]) || [])]
    if (!field || Number.isNaN(index) || !current[index]) return
    current.splice(index, 1)
    const nextForm = { ...this.data.form, [field]: current }
    this.syncForm(nextForm)
  },

  previewSectionImage(e) {
    const field = String(e.currentTarget.dataset.field || '')
    const current = String(e.currentTarget.dataset.url || '')
    const urls = ((this.data.form && this.data.form[field]) || []).map((url) => resolveMediaUrl(url))
    if (!current || !urls.length) return
    wx.previewImage({ current, urls })
  },

  async handleSubmit() {
    if (this.data.loading || this.data.submitting || this.data.blocked) return
    const userId = Number((this.data.currentUser && this.data.currentUser.id) || 0)
    if (!userId) return

    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: '提交申请',
        content: '确认提交教练申请吗？打回或驳回后仍可再次修改提交。',
        success: (res) => resolve(!!res.confirm),
        fail: () => resolve(false)
      })
    })
    if (!confirmed) return

    this.setData({ submitting: true })
    try {
      const response = await submitCoachApplication({
        user_id: userId,
        form: this.data.form
      })
      wx.showToast({ title: response.message || '提交成功', icon: 'success' })
      await this.loadPage()
    } catch (error) {
      wx.showToast({ title: (error && error.message) || '提交失败', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  }
})