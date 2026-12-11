function createUserError(message, code, extras = {}) {
  const error = new Error(message)
  error.code = code
  Object.assign(error, extras)
  return error
}

function formatErrorMessage(error, fallbackMessage) {
  if (error && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim()
  }
  return fallbackMessage || '操作失败'
}

function showUserError(error, fallbackMessage) {
  const message = formatErrorMessage(error, fallbackMessage)
  const modalCodes = new Set(['INVALID_DOMAIN', 'TLS_ERROR'])

  if (error && modalCodes.has(error.code)) {
    wx.showModal({
      title: '提示',
      content: message,
      showCancel: false
    })
    return
  }

  wx.showToast({ title: message, icon: 'none' })
}

function requestLoginCode() {
  return new Promise((resolve, reject) => {
    wx.login({
      success: (res) => {
        if (res.code) {
          resolve(res.code)
          return
        }
        reject(createUserError('获取微信登录 code 失败', 'WECHAT_LOGIN_CODE_EMPTY'))
      },
      fail: (error) => {
        reject(createUserError(
          '获取微信登录 code 失败',
          'WECHAT_LOGIN_CODE_FAIL',
          { cause: error }
        ))
      }
    })
  })
}

module.exports = {
  formatErrorMessage,
  requestLoginCode,
  showUserError
}