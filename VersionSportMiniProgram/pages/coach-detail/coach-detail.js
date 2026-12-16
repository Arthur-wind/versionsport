const { getCoachDetail } = require('../../services/coach.js')
const { buildMaterialSections } = require('../../utils/coach-materials.js')
const { withAvatarUrl } = require('../../utils/media.js')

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
      const response = await getCoachDetail(coachId, viewerId)
      this.setData({
        loading: false,
        coach: withAvatarUrl(response.coach),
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
