const API = require('./api.js')
const config = require('./config.js')

// 登录和注册共用服务状态，配置不完整时不申请一次性微信 code。
async function checkWechatAvailability(page) {
  if (page.data.checkingWechat) return false
  page.setData({ checkingWechat: true })
  let ready = false
  let message = ''
  try {
    const health = await API.request('/health', { authenticated: false, timeout: 5000 })
    ready = !!health && health.wechat_login_ready === true
    if (!ready) {
      message = config.useLocalDev
        ? '请在后端 .env 中配置小程序密钥后重新检测，也可以使用账号密码。'
        : '微信登录暂不可用，请使用账号密码。'
    }
  } catch (error) {
    message = formatErrorMessage(error, '暂时无法连接登录服务，请稍后重试。')
  } finally {
    page.setData({ checkingWechat: false, wechatReady: ready, wechatNotice: message })
  }
  return ready
}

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
  checkWechatAvailability,
  formatErrorMessage,
  requestLoginCode,
  showUserError
}
