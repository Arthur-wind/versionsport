const config = require('./config.js')

class API {
  static getBaseUrl() {
    return String(config.API_BASE || '').trim()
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
    const error = new Error(rawErrMsg ? `network error: ${rawErrMsg}` : 'network error: unknown')

    error.code = 'NETWORK_ERROR'
    error.rawErrMsg = rawErrMsg
    error.requestUrl = requestUrl

    if (lowerErrMsg.includes('url not in domain')) {
      error.code = 'INVALID_DOMAIN'
      error.message =
        `\u771f\u673a\u8bf7\u6c42\u57df\u540d\u672a\u914d\u7f6e\uff1a${this.getBaseUrl()}\n` +
        '\u8bf7\u5728\u5fae\u4fe1\u516c\u4f17\u5e73\u53f0\u5c06\u8be5\u57df\u540d\u52a0\u5165 request\u3001uploadFile\u3001downloadFile\u3001socket \u5408\u6cd5\u57df\u540d\uff0c\u7136\u540e\u91cd\u65b0\u4e0a\u4f20\u4f53\u9a8c\u7248\u3002'
      return error
    }

    if (lowerErrMsg.includes('ssl') || lowerErrMsg.includes('tls') || lowerErrMsg.includes('certificate')) {
      error.code = 'TLS_ERROR'
      error.message = `\u670d\u52a1\u5668 HTTPS \u8bc1\u4e66\u6821\u9a8c\u5931\u8d25\uff0c\u8bf7\u786e\u8ba4 ${config.legalDomain} \u7684 SSL \u8bc1\u4e66\u5df2\u751f\u6548\u4e14\u8bc1\u4e66\u94fe\u5b8c\u6574\u3002`
      return error
    }

    if (lowerErrMsg.includes('timeout')) {
      error.code = 'NETWORK_TIMEOUT'
      error.message = `\u8bf7\u6c42\u8d85\u65f6\uff0c\u8bf7\u68c0\u67e5 ${this.getBaseUrl()} \u662f\u5426\u53ef\u8bbf\u95ee\u3002`
      return error
    }

    if (lowerErrMsg.includes('connect') || lowerErrMsg.includes('refused')) {
      error.code = 'NETWORK_UNREACHABLE'
      error.message = `\u65e0\u6cd5\u8fde\u63a5\u5230 ${this.getBaseUrl()}\uff0c\u8bf7\u786e\u8ba4\u670d\u52a1\u7aef\u5df2\u6b63\u5e38\u542f\u52a8\u3002`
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
    // 服务器已知不可达时，快速拒绝，避免长时间等待框架超时
    if (config.serverUnreachable && !options.skipReachabilityCheck) {
      const error = new Error('服务器暂不可达')
      error.code = 'NETWORK_UNREACHABLE'
      error.rawErrMsg = 'server unreachable (cached)'
      error.requestUrl = `${config.API_BASE}${url}`
      return Promise.reject(error)
    }

    return new Promise((resolve, reject) => {
      const requestUrl = `${config.API_BASE}${url}`
      wx.request({
        url: requestUrl,
        method: options.method || 'GET',
        data: options.data || {},
        header: {
          'content-type': options.contentType || 'application/json',
          ...options.header
        },
        timeout: options.timeout || config.requestTimeout,
        success: (res) => {
          // 恢复服务器可达标记
          config.serverUnreachable = false

          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(res.data)
            return
          }

          const error = new Error((res.data && (res.data.message || res.data.error)) || `request failed: ${res.statusCode}`)
          error.statusCode = res.statusCode
          error.response = res.data
          reject(error)
        },
        fail: (err) => {
          const error = this.createNetworkError(err, requestUrl)
          // 标记服务器不可达，后续请求直接快速失败
          if (error.code === 'NETWORK_TIMEOUT' || error.code === 'NETWORK_UNREACHABLE') {
            config.serverUnreachable = true
          }
          this.debugRequestFailure(options.method || 'GET', requestUrl, options.timeout || config.requestTimeout, error)
          reject(error)
        }
      })
    })
  }

  static async checkServerHealth() {
    try {
      const response = await this.request('/health', { timeout: config.healthCheckTimeout, skipReachabilityCheck: true })
      return response.status === 'healthy'
    } catch (error) {
      return false
    }
  }

  static parseUploadResponse(res) {
    try {
      return typeof res.data === 'string' ? JSON.parse(res.data) : (res.data || {})
    } catch (e) {
      return { error: 'parse response failed' }
    }
  }

  static uploadFile(url, filePath, formData = {}, fieldName = 'file', timeout) {
    return new Promise((resolve, reject) => {
      const requestUrl = `${config.API_BASE}${url}`
      wx.uploadFile({
        url: requestUrl,
        filePath,
        name: fieldName,
        formData,
        timeout: timeout || config.uploadTimeout,
        success: (res) => {
          const data = this.parseUploadResponse(res)
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(data)
          else reject(new Error(data.error || data.message || `upload failed: ${res.statusCode}`))
        },
        fail: (err) => {
          const error = this.createNetworkError(err, requestUrl)
          this.debugRequestFailure('UPLOAD', requestUrl, timeout || config.uploadTimeout, error)
          reject(error)
        }
      })
    })
  }

  static async uploadFileWithRetry(url, filePath, formData = {}, fieldName = 'file') {
    const maxAttempts = 2
    let lastError = null

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const timeout = attempt === 1 ? config.uploadTimeout : config.uploadTimeout + 120000
        return await this.uploadFile(url, filePath, formData, fieldName, timeout)
      } catch (error) {
        lastError = error
        const isTimeout = String(error.message || '').toLowerCase().includes('timeout')
        if (!isTimeout || attempt >= maxAttempts) break
      }
    }

    throw lastError || new Error('upload failed')
  }

  static analyzeImage(imagePath, exerciseType = 'squat', userId = 1) {
    const query = this.buildQuery({ exercise_type: exerciseType, user_id: userId })
    return this.uploadFileWithRetry(`/analyze_image${query}`, imagePath, {}, 'image')
  }

  static analyzeVideo(videoPath, exerciseType = 'squat', userId = 1) {
    const query = this.buildQuery({ exercise_type: exerciseType, user_id: userId })
    return this.uploadFileWithRetry(`/analyze_video${query}`, videoPath, {}, 'video')
  }

  static getUserProfile(userId) {
    return this.request(`/user/profile${this.buildQuery({ user_id: userId })}`)
  }

  static updateUserProfile(userId, payload) {
    return this.request(`/user/profile/update${this.buildQuery({ user_id: userId })}`, { method: 'POST', data: payload })
  }

  static uploadUserAvatar(userId, filePath) {
    return this.uploadFileWithRetry(`/user/avatar/upload${this.buildQuery({ user_id: userId })}`, filePath, {}, 'avatar')
  }

  static getExerciseHistorySummary(userId, rangeType = 'today') {
    return this.request(`/exercise_records/summary${this.buildQuery({ user_id: userId, range_type: rangeType })}`)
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
    return this.request('/auth/wechat_quick_login', { method: 'POST', data: payload })
  }

  static wechatLogin(payload) {
    return this.request('/auth/wechat_login', { method: 'POST', data: payload })
  }

  static accountRegister(payload) {
    return this.request('/auth/account_register', { method: 'POST', data: payload })
  }

  static accountLogin(payload) {
    return this.request('/auth/account_login', { method: 'POST', data: payload })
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
    return this.uploadFileWithRetry(`/coach/chat/media/upload${this.buildQuery({ user_id: userId })}`, filePath, {}, fieldName)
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
    return this.uploadFileWithRetry(`/coach/applications/media/upload${this.buildQuery({ user_id: userId })}`, filePath, {}, fieldName)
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
