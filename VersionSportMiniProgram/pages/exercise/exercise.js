const { getTrainingPlanHome } = require('../../services/training.js')
const { requestConsent } = require('../../utils/privacy.js')
const { getToken: getSessionToken } = require('../../core/session.js')
const { analyzeImage, analyzeVideo } = require('../../services/analysis.js')
const { qualityIssue, retryAdvice, qualityFacts } = require('../../utils/capture-view.js')
const { exerciseOptions, exerciseGuideMap } = require('../../utils/exercises.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')

const DEFAULT_GUIDE = {
  title: '标准动作参考',
  subtitle: '先看看示意图，确保全身都在画面里。',
  camera: '建议全身入镜',
  framing: '环境明亮稳定',
  focus: '人物位于画面中央',
  tips: [
    '开始前先预留完整动作空间，避免手脚出框。',
    '尽量让人物和背景形成清晰对比，便于识别。'
  ]
}

const DEFAULT_PLAN_SUMMARY = {
  title: '我的计划',
  description: '登录后创建每日训练计划，支持模板复用和教练下发。',
  pendingCount: 0,
  todayPendingCount: 0,
  coachPendingCount: 0,
  actionText: '进入计划'
}

function getGuideByExerciseId(exerciseId) {
  const guide = exerciseGuideMap[exerciseId] || {}
  return {
    ...DEFAULT_GUIDE,
    ...guide,
    tips: Array.isArray(guide.tips) && guide.tips.length ? guide.tips : DEFAULT_GUIDE.tips
  }
}

Page({
  data: {
    text: {
      placeholder: '选个动作，看看标准姿势',
      guideLabel: '动作要点',
      tipTitle: '开练前看一眼',
      modeTitle: '选择训练方式',
      realtimeName: '边练边看',
      realtimeDesc: '打开相机，AI实时分析',
      videoName: '录完再分析',
      videoDesc: '按完整动作或有效支撑时长评分',
      imageName: '拍照快评',
      imageDesc: '只评照片中可见的姿势',
      uploadTap: '点击选取',
      cancel: '取消',
      confirm: '确定',
      planTitle: '训练安排',
      planLoginDesc: '登录后可以给自己排训练，教练也能给你布置任务',
      planReadyDesc: '今天还有 {count} 项训练待完成',
      planDoneDesc: '查看训练安排或添加新计划'
    },
    currentExercise: 'squat',
    exerciseList: exerciseOptions,
    showUploadModal: false,
    uploadModalTitle: '',
    uploadType: '',
    isUploading: false,
    uploadedFile: null,
    uploadedFilePath: '',
    uploadedFileName: '',
    uploadedVideoCoverPath: '',
    exerciseImage: '',
    exerciseGuide: DEFAULT_GUIDE,
    avatarUrl: '/images/icons/default.png',
    planSummary: DEFAULT_PLAN_SUMMARY
  },

  onLoad() {
    this.planSummaryRequest = null
    this.lastPlanSummaryLoadedAt = 0
    this.setData({ currentExercise: getApp().globalData.currentExercise || 'squat' })
    this.syncAvatar()
    this.loadExerciseImage()
    this.loadPlanSummary(true)
  },

  onShow() {
    const token = getSessionToken()
    if (token !== this.viewerToken) {
      this.viewerToken = token
      this.uploadRequest = null
      this.setData({ showUploadModal: false, uploadedFile: null, uploadedFilePath: '', uploadedVideoCoverPath: '' })
    }
    this.syncAvatar()
    this.loadPlanSummary()
  },

  syncAvatar() {
    const app = getApp()
    const fallback = '/images/icons/default.png'
    const avatarUrl = (app.globalData && app.globalData.avatarUrl) || fallback
    this.setData({ avatarUrl })
  },

  getCurrentUserId() {
    const app = getApp()
    return app.isLoggedIn && app.isLoggedIn() ? Number(app.globalData.userId || 0) : 0
  },

  async loadPlanSummary(force = false) {
    if (this.planSummaryRequest) {
      return this.planSummaryRequest
    }
    if (!force && this.lastPlanSummaryLoadedAt && Date.now() - this.lastPlanSummaryLoadedAt < 5000) {
      return null
    }

    const userId = this.getCurrentUserId()
    if (!userId) {
      this.setData({
        planSummary: {
          ...DEFAULT_PLAN_SUMMARY,
          description: this.data.text.planLoginDesc
        }
      })
      return null
    }

    const token = getSessionToken()
    this.planSummaryRequest = getTrainingPlanHome(userId)
      .then((response) => {
        if (token !== getSessionToken()) return
        const overview = response.overview || {}
        const pendingCount = Number(overview.pending_count || 0)
        const todayPendingCount = Number(overview.today_pending_count || 0)
        const coachPendingCount = Number(overview.coach_pending_count || 0)
        const description = todayPendingCount > 0
          ? this.data.text.planReadyDesc.replace('{count}', todayPendingCount)
          : this.data.text.planDoneDesc

        this.lastPlanSummaryLoadedAt = Date.now()
        this.setData({
          planSummary: {
            title: this.data.text.planTitle,
            description,
            pendingCount,
            todayPendingCount,
            coachPendingCount,
            actionText: '进入计划'
          }
        })
      })
      .catch(() => {
        this.setData({ planSummary: DEFAULT_PLAN_SUMMARY })
      })
      .finally(() => {
        this.planSummaryRequest = null
      })

    return this.planSummaryRequest
  },

  ensureLoginBeforeUpload() {
    if (this.getCurrentUserId() > 0) return true
    wx.showModal({
      title: '请先登录',
      content: '登录后才会把运动记录同步到你的个人账户，是否现在去登录？',
      confirmText: '去登录',
      success: (res) => {
        if (res.confirm) wx.navigateTo({ url: '/pages/login/login?returnTo=exercise' })
      }
    })
    return false
  },

  selectExercise(e) {
    const type = e.currentTarget.dataset.type
    this.setData({ currentExercise: type })
    getApp().globalData.currentExercise = type
    this.loadExerciseImage()
  },

  loadExerciseImage() {
    const current = this.data.exerciseList.find((item) => item.id === this.data.currentExercise)
    this.setData({
      exerciseImage: current ? current.image : '',
      exerciseGuide: getGuideByExerciseId(this.data.currentExercise)
    })
  },

  onRealtimeMode() {
    if (!this.ensureLoginBeforeUpload()) return
    wx.navigateTo({ url: `/pages/realtime/realtime?exerciseType=${this.data.currentExercise}` })
  },

  onVideoUploadMode() {
    if (!this.ensureLoginBeforeUpload()) return
    this.setData({
      showUploadModal: true,
      uploadModalTitle: '上传视频',
      uploadType: 'video',
      uploadedFile: null,
      uploadedFilePath: '',
      uploadedFileName: '',
      uploadedVideoCoverPath: ''
    })
  },

  onImageMode() {
    if (!this.ensureLoginBeforeUpload()) return
    this.setData({
      showUploadModal: true,
      uploadModalTitle: '上传图片',
      uploadType: 'image',
      uploadedFile: null,
      uploadedFilePath: '',
      uploadedFileName: '',
      uploadedVideoCoverPath: ''
    })
  },

  onUploadTap() {
    if (this.data.isUploading) return
    if (this.data.uploadType === 'video') this.chooseVideo()
    else this.chooseImage()
  },

  chooseVideo() {
    wx.chooseVideo({
      sourceType: ['album', 'camera'],
      maxDuration: 30,
      camera: 'back',
      compressed: true,
      success: (res) => {
        const filePath = res.tempFilePath || res.path || ''
        const fileName = filePath.split('/').pop() || 'video'
        const extension = fileName.toLowerCase().split('.').pop()
        const allowedExtensions = ['mp4', 'mov', 'avi', 'mkv']
        if (!allowedExtensions.includes(extension)) {
          wx.showToast({ title: '仅支持 mp4/mov/avi/mkv 视频', icon: 'none' })
          return
        }
        if ((res.size || 0) > 50 * 1024 * 1024) {
          wx.showToast({ title: '视频超过 50MB 限制', icon: 'none' })
          return
        }
        if ((res.duration || 0) > 30) {
          wx.showToast({ title: '仅支持 30 秒内视频', icon: 'none' })
          return
        }
        this.setData({
          uploadedFile: res,
          uploadedFilePath: filePath,
          uploadedFileName: fileName,
          uploadedVideoCoverPath: res.thumbTempFilePath || ''
        })
      },
      fail: (error) => this.showPickerError(error, '无法选择视频')
    })
  },

  chooseImage() {
    wx.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const filePath = (res.tempFilePaths && res.tempFilePaths[0]) || ''
        const fileName = filePath.split('/').pop() || 'image'
        const extension = fileName.toLowerCase().split('.').pop()
        if (!['jpg', 'jpeg', 'png'].includes(extension)) {
          wx.showToast({ title: '仅支持 jpg/jpeg/png 图片', icon: 'none' })
          return
        }
        wx.getFileInfo({
          filePath,
          success: (fileInfo) => {
            if ((fileInfo.size || 0) > 5 * 1024 * 1024) {
              wx.showToast({ title: '图片超过 5MB 限制', icon: 'none' })
              return
            }
            this.setData({
              uploadedFile: { tempFilePath: filePath, name: fileName, size: fileInfo.size },
              uploadedFilePath: filePath,
              uploadedFileName: fileName,
              uploadedVideoCoverPath: ''
            })
          },
          fail: () => {
            this.setData({
              uploadedFile: { tempFilePath: filePath, name: fileName },
              uploadedFilePath: filePath,
              uploadedFileName: fileName,
              uploadedVideoCoverPath: ''
            })
          }
        })
      },
      fail: (error) => this.showPickerError(error, '无法选择图片')
    })
  },

  showPickerError(error, message) {
    const description = String((error && error.errMsg) || '')
    if (!/cancel/i.test(description)) wx.showToast({ title: message, icon: 'none' })
  },

  closeUploadModal() {
    if (this.data.isUploading) return
    this.uploadRequest = null
    this.setData({
      showUploadModal: false,
      uploadedFile: null,
      uploadedFilePath: '',
      uploadedFileName: '',
      uploadedVideoCoverPath: ''
    })
  },

  onPreviewVideoError() {
    wx.showToast({ title: '视频预览失败，请重新选择', icon: 'none' })
  },

  toAnalysisResultPage(result, uploadType) {
    const app = getApp()
    app.globalData.analysisResult = {
      result,
      exerciseType: this.data.currentExercise,
      uploadType,
      videoCoverPath: this.data.uploadedVideoCoverPath
    }
    wx.navigateTo({
      url: '/pages/analysis/analysis',
      fail: () => {
        app.globalData.analysisResult = null
        wx.showToast({ title: '无法打开分析结果', icon: 'none' })
      }
    })
  },

  async confirmUpload() {
    if (this.data.isUploading) return
    const { uploadType, uploadedFile, currentExercise } = this.data
    const userId = this.getCurrentUserId()
    if (!userId) {
      this.closeUploadModal()
      this.ensureLoginBeforeUpload()
      return
    }
    if (!uploadedFile) {
      wx.showToast({ title: '请先选择文件', icon: 'none' })
      return
    }

    const token = getSessionToken()
    this.setData({ isUploading: true })
    if (token !== this.viewerToken || !await requestConsent('upload') || token !== getSessionToken() || !this.data.showUploadModal) {
      this.setData({ isUploading: false })
      return
    }
    wx.showLoading({ title: '正在分析…', mask: true })

    let result
    try {
      const filePath = uploadedFile.tempFilePath || uploadedFile.path
      const previous = this.uploadRequest
      if (!previous || previous.filePath !== filePath || previous.exerciseType !== currentExercise) {
        this.uploadRequest = { filePath, exerciseType: currentExercise, key: `upload-${Date.now()}-${Math.random().toString(36).slice(2)}` }
      }
      result = uploadType === 'video'
        ? await analyzeVideo(filePath, currentExercise, this.uploadRequest.key)
        : await analyzeImage(filePath, currentExercise, this.uploadRequest.key)
    } catch (error) {
      result = { success: false, error: error.message, result_quality: error.response && error.response.result_quality }
    } finally {
      wx.hideLoading()
      this.setData({ isUploading: false })
    }

    const pages = getCurrentPages()
    if (getSessionToken() !== token || pages[pages.length - 1] !== this) return
    if (result && result.success) {
      this.toAnalysisResultPage(result, uploadType)
      this.closeUploadModal()
    } else {
      const issue = uploadType === 'video' && qualityIssue(result && result.result_quality)
      const content = issue ? [retryAdvice(issue), result.error, qualityFacts(result.result_quality)].filter(Boolean).join('\n')
        : (result && (result.error || result.message)) || '请重新拍摄后再试'
      wx.showModal({ title: '分析未完成', content, showCancel: false, confirmText: '知道了' })
    }
  },

  goToTrainingPlans() {
    const url = this.getCurrentUserId() ? '/pages/training-plan/training-plan?tab=plans' : '/pages/login/login?returnTo=plan'
    wx.navigateTo({ url })
  },

  onAvatarClick() {
    openRootPage(ROOT_ROUTES.profile)
  }
})
