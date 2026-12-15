const config = require('./config.js')

class API {
  static getBaseUrl() {
    return String(config.API_BASE || '').trim()
  }

  static getConfiguredBaseUrl() {
    const baseUrl = this.getBaseUrl()
    if (!baseUrl) {
      const error = new Error('当前版本尚未配置服务器地址')
      error.code = 'SERVER_NOT_CONFIGURED'
      throw error
    }
    return baseUrl
  }

  static getSessionToken() {
    const app = typeof getApp === 'function' ? getApp() : null
    return (app && app.globalData && app.globalData.sessionToken) || ''
  }

  static authHeader(token) {
    return token ? { Authorization: 'Bearer ' + token } : {}
  }

  static createResponseError(statusCode, data, token, invalidateSession) {
    const detail = data && data.detail
    const message = data && (data.message || data.error || (typeof detail === 'string' ? detail : detail && detail.message))
    const error = new Error(message || '请求失败（' + statusCode + '）')
    error.code = data && (data.code || (detail && detail.code))
    error.statusCode = statusCode
    error.response = data

    if (statusCode === 401 && token && invalidateSession) {
      getApp().expireUserSession(token)
    }

    return error
  }

  static debugRequestFailure(method, requestUrl, timeout, error) {
    const shouldLog = config.debugNetwork || (error && error.code === 'NETWORK_TIMEOUT')
    if (!shouldLog) return

    console.error('[API request failed]', {
      method,
      url: requestUrl,
      timeout,
      code: error && error.code,
      message: error && error.message,
      rawErrMsg: error && error.rawErrMsg
    })
  }

  static createNetworkError(err, requestUrl) {
    const rawErrMsg = String((err && err.errMsg) || '').trim()
    const lowerErrMsg = rawErrMsg.toLowerCase()
    const error = new Error('网络请求失败，请检查网络后重试')

    error.code = 'NETWORK_ERROR'
    error.rawErrMsg = rawErrMsg
    error.requestUrl = requestUrl

    if (lowerErrMsg.includes('url not in domain')) {
      error.code = 'INVALID_DOMAIN'
      error.message = '当前服务器域名未获微信授权，请联系应用维护人员。'
      return error
    }

    if (lowerErrMsg.includes('ssl') || lowerErrMsg.includes('tls') || lowerErrMsg.includes('certificate')) {
      error.code = 'TLS_ERROR'
      error.message = '服务器 HTTPS 证书校验失败，请联系应用维护人员。'
      return error
    }

    if (lowerErrMsg.includes('timeout')) {
      error.code = 'NETWORK_TIMEOUT'
      error.message = '请求超时，请稍后重试。'
      return error
    }

    if (lowerErrMsg.includes('connect') || lowerErrMsg.includes('refused')) {
      error.code = 'NETWORK_UNREACHABLE'
      error.message = '暂时无法连接服务器，请检查网络后重试。'
      return error
    }

    return error
  }

  static buildQuery(params = {}) {
    const query = Object.keys(params)
      .filter((key) => params[key] !== undefined && params[key] !== null && params[key] !== '')
      .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
      .join('&')

    return query ? `?${query}` : ''
  }

  static resolveMediaUrl(url) {
    const value = String(url || '').trim()
    if (!value) return ''
    if (/^https?:\/\//.test(value)) return value
    if (value.startsWith('/images/')) return value
    const normalized = value.startsWith('/') ? value : `/${value}`
    return `${config.API_BASE}${normalized}`
  }

  static request(url, options = {}) {
    return new Promise((resolve, reject) => {
      const requestUrl = this.getConfiguredBaseUrl() + url
      const token = options.authenticated === false ? '' : this.getSessionToken()
      wx.request({
        url: requestUrl,
        method: options.method || 'GET',
        data: options.data || {},
        header: {
          'content-type': options.contentType || 'application/json',
          ...options.header,
          ...this.authHeader(token)
        },
        timeout: options.timeout || config.requestTimeout,
        success: (res) => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(res.data)
            return
          }
          reject(this.createResponseError(res.statusCode, res.data, token, options.invalidateSession !== false))
        },
        fail: (err) => {
          const error = this.createNetworkError(err, requestUrl)
          this.debugRequestFailure(options.method || 'GET', requestUrl, options.timeout || config.requestTimeout, error)
          reject(error)
        }
      })
    })
  }

  static parseUploadResponse(res) {
    try {
      return typeof res.data === 'string' ? JSON.parse(res.data) : (res.data || {})
    } catch (e) {
      throw new Error('服务器返回了无法读取的上传结果')
    }
  }

  static uploadFile(url, filePath, fieldName = 'file') {
    return new Promise((resolve, reject) => {
      const requestUrl = this.getConfiguredBaseUrl() + url
      const token = this.getSessionToken()
      wx.uploadFile({
        url: requestUrl,
        filePath,
        name: fieldName,
        header: this.authHeader(token),
        timeout: config.uploadTimeout,
        success: (res) => {
          let data
          try {
            data = this.parseUploadResponse(res)
          } catch (error) {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              reject(error)
              return
            }
          }
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(data)
          else reject(this.createResponseError(res.statusCode, data, token, true))
        },
        fail: (err) => {
          const error = this.createNetworkError(err, requestUrl)
          this.debugRequestFailure('UPLOAD', requestUrl, config.uploadTimeout, error)
          reject(error)
        }
      })
    })
  }

  static analyzeImage(imagePath, exerciseType = 'squat', recordKey) {
    const query = this.buildQuery({ exercise_type: exerciseType, client_record_key: recordKey })
    return this.uploadFile(`/analyze_image${query}`, imagePath, 'image')
  }

  static analyzeVideo(videoPath, exerciseType = 'squat', recordKey) {
    const query = this.buildQuery({ exercise_type: exerciseType, client_record_key: recordKey })
    return this.uploadFile(`/analyze_video${query}`, videoPath, 'video')
  }

  static getUserProfile(userId) {
    return this.request(`/user/profile${this.buildQuery({ user_id: userId })}`)
  }

  static updateUserProfile(userId, payload) {
    return this.request(`/user/profile/update${this.buildQuery({ user_id: userId })}`, { method: 'POST', data: payload })
  }

  static uploadUserAvatar(userId, filePath) {
    return this.uploadFile(`/user/avatar/upload${this.buildQuery({ user_id: userId })}`, filePath, 'avatar')
  }

  static getExerciseHistorySummary(userId, rangeType = 'today') {
    return this.request(`/exercise_records/summary${this.buildQuery({ user_id: userId, range_type: rangeType })}`)
  }

  static getEnergyDay(date) {
    return this.request('/energy/day' + this.buildQuery({ date }))
  }

  static addMeal(data) {
    return this.request('/energy/meals', { method: 'POST', data })
  }

  static updateMeal(id, data) {
    return this.request('/energy/meals/' + id, { method: 'PUT', data })
  }

  static deleteMeal(id) {
    return this.request('/energy/meals/' + id, { method: 'DELETE' })
  }

  static getTodayCheckin(userId) {
    return this.request(`/checkins/today${this.buildQuery({ user_id: userId })}`)
  }

  static submitTodayCheckin(userId) {
    return this.request('/checkins/today', { method: 'POST', data: { user_id: userId } })
  }

  static getCheckinCalendar(userId, year, month) {
    return this.request(`/checkins/calendar${this.buildQuery({ user_id: userId, year, month })}`)
  }

  static getTrainingPlanHome(userId) {
    return this.request(`/training-plans/home${this.buildQuery({ user_id: userId })}`)
  }

  static createTrainingPlanTemplate(payload = {}) {
    return this.request('/training-plans/templates', { method: 'POST', data: payload })
  }

  static toggleTrainingPlanFavorite(payload = {}) {
    return this.request('/training-plans/templates/favorite', { method: 'POST', data: payload })
  }

  static createTrainingPlan(payload = {}) {
    return this.request('/training-plans', { method: 'POST', data: payload })
  }

  static shareCoachTrainingPlan(payload = {}) {
    return this.request('/training-plans/coach-share', { method: 'POST', data: payload })
  }

  static completeTrainingPlan(payload = {}) {
    return this.request('/training-plans/complete', { method: 'POST', data: payload })
  }

  static wechatRegister(payload) {
    return this.request('/auth/wechat_quick_login', { method: 'POST', data: payload, authenticated: false })
  }

  static wechatLogin(payload) {
    return this.request('/auth/wechat_login', { method: 'POST', data: payload, authenticated: false })
  }

  static accountRegister(payload) {
    return this.request('/auth/account_register', { method: 'POST', data: payload, authenticated: false })
  }

  static accountLogin(payload) {
    return this.request('/auth/account_login', { method: 'POST', data: payload, authenticated: false })
  }

  static logout() {
    return this.request('/auth/logout', { method: 'POST', timeout: 3000, invalidateSession: false })
  }

  static wechatQuickLogin(payload) {
    return this.wechatRegister(payload)
  }

  static coachChat(payload = {}) {
    return this.request('/ai/coach/chat', {
      method: 'POST',
      data: payload,
      timeout: 45000
    })
  }

  static saveExerciseRecord(params = {}) {
    return this.request(`/save_exercise_record${this.buildQuery(params)}`, { method: 'POST' })
  }

  static getCoachCards(userId) {
    return this.request(`/coach/cards${this.buildQuery({ user_id: userId })}`)
  }

  static getCoachBindingStatus(userId) {
    return this.request(`/coach/binding/status${this.buildQuery({ user_id: userId })}`)
  }

  static requestCoachBinding(payload = {}) {
    return this.request('/coach/binding/request', { method: 'POST', data: payload })
  }

  static getCoachDashboard(coachId) {
    return this.request(`/coach/students/dashboard${this.buildQuery({ coach_id: coachId })}`)
  }

  static respondCoachBinding(payload = {}) {
    return this.request('/coach/binding/respond', { method: 'POST', data: payload })
  }

  static getCoachChatMessages(userId, targetUserId) {
    return this.request(`/coach/chat/messages${this.buildQuery({ user_id: userId, target_user_id: targetUserId })}`)
  }

  static sendCoachChatMessage(payload = {}) {
    return this.request('/coach/chat/messages', { method: 'POST', data: payload })
  }

  static uploadCoachChatMedia(userId, filePath, fieldName = 'file') {
    return this.uploadFile(`/coach/chat/media/upload${this.buildQuery({ user_id: userId })}`, filePath, fieldName)
  }

  static requestLiveGuidance(payload = {}) {
    return this.request('/coach/live/request', { method: 'POST', data: payload })
  }

  static getCoachApplicationStatus(userId) {
    return this.request(`/coach/applications/status${this.buildQuery({ user_id: userId })}`)
  }

  static submitCoachApplication(payload = {}) {
    return this.request('/coach/applications/submit', { method: 'POST', data: payload, timeout: 45000 })
  }

  static uploadCoachApplicationMedia(userId, filePath, fieldName = 'file') {
    return this.uploadFile(`/coach/applications/media/upload${this.buildQuery({ user_id: userId })}`, filePath, fieldName)
  }

  static getCoachDetail(coachId, viewerId = 0) {
    return this.request(`/coach/detail${this.buildQuery({ coach_id: coachId, viewer_id: viewerId })}`)
  }

  static getVipOverview(userId) {
    return this.request(`/vip/overview${this.buildQuery({ user_id: userId })}`)
  }

  static activateVipMembership(payload = {}) {
    return this.request('/vip/activate', { method: 'POST', data: payload })
  }

  static trackAppUsage(payload = {}) {
    return this.request('/app/usage/track', { method: 'POST', data: payload })
  }

  static getAdminOverview(userId, days = 14, months = 6) {
    return this.request(`/admin/app/overview${this.buildQuery({ user_id: userId, days, months })}`)
  }

  static getAdminUserDetail(userId, targetUserId) {
    return this.request(`/admin/app/users/detail${this.buildQuery({ user_id: userId, target_user_id: targetUserId })}`)
  }
  static getAdminUsers(userId, keyword = '', role = '') {
    return this.request(`/admin/app/users${this.buildQuery({ user_id: userId, keyword, role })}`)
  }

  static updateAdminUserRole(payload = {}) {
    return this.request('/admin/app/users/role', { method: 'POST', data: payload })
  }

  static getAdminCoachApplications(userId, status = '') {
    return this.request(`/admin/app/coach-applications${this.buildQuery({ user_id: userId, status })}`)
  }

  static reviewAdminCoachApplication(payload = {}) {
    return this.request('/admin/app/coach-applications/review', { method: 'POST', data: payload })
  }
}

module.exports = API
