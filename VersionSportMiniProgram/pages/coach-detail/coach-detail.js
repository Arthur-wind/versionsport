const API = require('../../utils/api.js')

function buildMaterialSections(application) {
  if (!application || !application.materials) return []
  const materials = application.materials || {}
  const sections = [
    { key: 'national_certificates', title: '国家职业资格证书', note: '', urls: materials.national_certificates || [] },
    { key: 'cbba_certificates', title: 'CBBA 证书', note: materials.cbba_note || '', urls: materials.cbba_certificates || [] },
    { key: 'emergency_certificates', title: '急救证书', note: '', urls: materials.emergency_certificates || [] },
    { key: 'physique_photos', title: '训练痕迹形体照', note: '', urls: materials.physique_photos || [] },
    { key: 'competition_results', title: '竞赛成绩', note: materials.competition_note || '', urls: materials.competition_results || [] },
    { key: 'international_certificates', title: '国际认证', note: materials.international_note || '', urls: materials.international_certificates || [] },
    { key: 'health_reports', title: '健康证明', note: '', urls: materials.health_reports || [] },
    { key: 'no_crime_records', title: '无犯罪记录证明', note: '', urls: materials.no_crime_records || [] },
    { key: 'success_case_images', title: '成功案例', note: materials.success_cases_note || '', urls: materials.success_case_images || [] }
  ]
  return sections
    .map((item) => ({ ...item, urls: (item.urls || []).map((url) => API.resolveMediaUrl(url)) }))
    .filter((item) => item.urls.length || item.note)
}

Page({
  data: {
    loading: true,
    coach: null,
    application: null,
    materialSections: []
  },

  onLoad(options = {}) {
    const coachId = Number(options.coach_id || 0)
    const viewerId = Number(options.viewer_id || getApp().globalData.userId || 0)
    if (!coachId) {
      wx.showToast({ title: '\u6559\u7ec3\u4fe1\u606f\u4e0d\u5b58\u5728', icon: 'none' })
      return
    }
    this.loadDetail(coachId, viewerId)
  },

  async loadDetail(coachId, viewerId) {
    this.setData({ loading: true })
    try {
      const response = await API.getCoachDetail(coachId, viewerId)
      this.setData({
        loading: false,
        coach: response.coach || null,
        application: response.application || null,
        materialSections: buildMaterialSections(response.application)
      })
    } catch (error) {
      this.setData({ loading: false })
      wx.showToast({ title: (error && error.message) || '\u52a0\u8f7d\u5931\u8d25', icon: 'none' })
    }
  },

  previewImages(e) {
    const sectionIndex = Number(e.currentTarget.dataset.sectionIndex)
    const imageIndex = Number(e.currentTarget.dataset.imageIndex)
    const section = this.data.materialSections[sectionIndex]
    if (!section || !section.urls || !section.urls.length) return
    const current = section.urls[imageIndex] || section.urls[0]
    wx.previewImage({ current, urls: section.urls })
  }
})