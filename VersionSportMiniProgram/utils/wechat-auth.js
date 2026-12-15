const config = require('./config.js')
const { getHealth } = require('../services/auth.js')
const { formatErrorMessage } = require('../core/ui.js')

// 登录和注册共用服务状态，配置不完整时不申请一次性微信 code。
async function checkWechatAvailability(page) {
  if (page.data.checkingWechat) return false
  page.setData({ checkingWechat: true })
  let ready = false
  let message = ''
  try {
    const health = await getHealth()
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
  requestLoginCode
}
