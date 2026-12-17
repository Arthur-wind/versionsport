const config = require('../utils/config.js')
const session = require('./session.js')

let unauthorizedHandler = null

function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : null
}

function getBaseUrl() {
  return String(config.API_BASE || '').trim()
}

function getConfiguredBaseUrl() {
  const baseUrl = getBaseUrl()
  if (!baseUrl) {
    const error = new Error(config.deviceConfigMissing
      ? '真机尚未配置后端。请在 utils/config.js 设置 DEVICE_API_BASE，填写电脑的局域网地址或 HTTPS 测试域名。'
      : '当前版本尚未配置服务器地址')
    error.code = 'SERVER_NOT_CONFIGURED'
    throw error
  }
  return baseUrl
}

function getSessionToken() {
  return session.getToken()
}

function authHeader(token) {
  return token ? { Authorization: 'Bearer ' + token } : {}
}

function createResponseError(statusCode, data, token, invalidateSession) {
  const detail = data && data.detail
  const message = data && (data.message || data.error || (typeof detail === 'string' ? detail : detail && detail.message))
  const error = new Error(message || '请求失败（' + statusCode + '）')
  error.code = data && (data.code || (detail && detail.code))
  error.statusCode = statusCode
  error.response = data

  if (statusCode === 401 && token && invalidateSession && unauthorizedHandler) {
    try {
      unauthorizedHandler(token)
    } catch (handlerError) {}
  }

  return error
}

function debugRequestFailure(method, requestUrl, timeout, error) {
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

function createNetworkError(err, requestUrl, channel = 'request') {
  const rawErrMsg = String((err && err.errMsg) || '').trim()
  const lowerErrMsg = rawErrMsg.toLowerCase()
  const error = new Error('网络请求失败，请检查网络后重试')

  error.code = 'NETWORK_ERROR'
  error.rawErrMsg = rawErrMsg
  error.requestUrl = requestUrl

  const localHttp = config.useLocalDev && /^http:\/\//i.test(requestUrl)
  if (lowerErrMsg.includes('url not in domain')) {
    error.code = 'INVALID_DOMAIN'
    if (localHttp) {
      error.message = '微信拦截了本地请求。真机请用同一局域网内电脑的 IP，模拟器请检查本地调试设置。'
    } else if (config.useLocalDev) {
      error.message = '微信拦截了请求。请核对当前 AppID 的 ' + channel + ' 合法域名和端口。'
    } else {
      error.message = '当前服务器域名未获微信授权，请联系应用维护人员。'
    }
    return error
  }

  if (lowerErrMsg.includes('ssl') || lowerErrMsg.includes('tls') || lowerErrMsg.includes('certificate')) {
    error.code = 'TLS_ERROR'
    error.message = '服务器 HTTPS 证书校验失败，请联系应用维护人员。'
    return error
  }

  if (/timed?[_ -]?out/.test(lowerErrMsg)) {
    error.code = 'NETWORK_TIMEOUT'
    error.message = localHttp ? '本地请求超时，请检查后端服务和网络。' : '请求超时，请稍后重试。'
    return error
  }

  if (/connect|refused|unreachable|ehostunreach|enetunreach/.test(lowerErrMsg)) {
    error.code = 'NETWORK_UNREACHABLE'
    error.message = localHttp ? '无法连接电脑，请检查后端监听地址和端口。' : '暂时无法连接服务器，请检查网络后重试。'
    return error
  }

  return error
}

function buildQuery(params = {}) {
  const query = Object.keys(params)
    .filter((key) => params[key] !== undefined && params[key] !== null && params[key] !== '')
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
    .join('&')

  return query ? `?${query}` : ''
}

function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const requestUrl = getConfiguredBaseUrl() + url
    const token = options.authenticated === false ? '' : getSessionToken()
    wx.request({
      url: requestUrl,
      method: options.method || 'GET',
      data: options.data || {},
      header: {
        'content-type': options.contentType || 'application/json',
        ...options.header,
        ...authHeader(token)
      },
      timeout: options.timeout || config.requestTimeout,
      success: (res) => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data)
          return
        }
        reject(createResponseError(res.statusCode, res.data, token, options.invalidateSession !== false))
      },
      fail: (err) => {
        const error = createNetworkError(err, requestUrl)
        debugRequestFailure(options.method || 'GET', requestUrl, options.timeout || config.requestTimeout, error)
        reject(error)
      }
    })
  })
}

function parseUploadResponse(res) {
  try {
    return typeof res.data === 'string' ? JSON.parse(res.data) : (res.data || {})
  } catch (e) {
    throw new Error('服务器返回了无法读取的上传结果')
  }
}

function uploadFile(url, filePath, fieldName = 'file') {
  return new Promise((resolve, reject) => {
    const requestUrl = getConfiguredBaseUrl() + url
    const token = getSessionToken()
    wx.uploadFile({
      url: requestUrl,
      filePath,
      name: fieldName,
      header: authHeader(token),
      timeout: config.uploadTimeout,
      success: (res) => {
        let data
        try {
          data = parseUploadResponse(res)
        } catch (error) {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            reject(error)
            return
          }
        }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(data)
        else reject(createResponseError(res.statusCode, data, token, true))
      },
      fail: (err) => {
        const error = createNetworkError(err, requestUrl, 'uploadFile')
        debugRequestFailure('UPLOAD', requestUrl, config.uploadTimeout, error)
        reject(error)
      }
    })
  })
}

module.exports = {
  request,
  uploadFile,
  buildQuery,
  getBaseUrl,
  getConfiguredBaseUrl,
  getSessionToken,
  authHeader,
  setUnauthorizedHandler,
  parseUploadResponse,
  createResponseError,
  createNetworkError
}
