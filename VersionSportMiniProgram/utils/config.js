const LOCAL_DEV_HOST = '127.0.0.1:8001'
// 仅真机开发版可指定局域网测试地址。留空时复用已配置的 HTTPS 服务。
const DEVICE_API_BASE = ''
const RELEASE_API_BASE = ''

function resolveRuntimeEnv() {
  try {
    const info = wx.getAccountInfoSync && wx.getAccountInfoSync()
    return (info && info.miniProgram && info.miniProgram.envVersion) || 'release'
  } catch (error) {
    return 'release'
  }
}

function isDevice() {
  try {
    const info = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync && wx.getSystemInfoSync()
    return !!(info && info.platform && info.platform !== 'devtools')
  } catch (error) {
    return true
  }
}

function serverOrigin(value, allowLan) {
  const origin = value.trim().replace(/\/+$/, '')
  const match = /^(https?):\/\/([a-z0-9.-]+)(?::([1-9]\d{0,4}))?$/i.exec(origin)
  if (!match || Number(match[3]) > 65535) return ''
  const host = match[2]
  if (/^[\d.]+$/.test(host)) {
    if (!allowLan || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return ''
    const parts = host.split('.')
    return parts.length === 4 && parts.every(n => String(Number(n)) === n && Number(n) <= 255) ? origin : ''
  }
  return match[1] === 'https' && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) ? origin : ''
}

const runtimeEnv = resolveRuntimeEnv()
const useLocalDev = runtimeEnv === 'develop'
const device = useLocalDev && isDevice()
const releaseBase = serverOrigin(RELEASE_API_BASE, false)
const apiBase = !useLocalDev ? releaseBase : device
  ? serverOrigin(DEVICE_API_BASE.trim() || releaseBase, true)
  : 'http://' + LOCAL_DEV_HOST

const config = {
  useLocalDev,
  deviceConfigMissing: device && !apiBase,
  API_BASE: apiBase,
  WS_BASE: apiBase.replace(/^http/i, 'ws'),
  uploadTimeout: 300000,
  requestTimeout: 15000,
  enableUsageTracking: runtimeEnv !== 'develop',
  debugNetwork: runtimeEnv === 'develop'
}

module.exports = config
