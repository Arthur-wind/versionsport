const LOCAL_DEV_HOST = '127.0.0.1:8001'
const RELEASE_API_BASE = ''

function resolveRuntimeEnv() {
  try {
    const info = wx.getAccountInfoSync && wx.getAccountInfoSync()
    return (info && info.miniProgram && info.miniProgram.envVersion) || 'release'
  } catch (error) {
    return 'release'
  }
}

const runtimeEnv = resolveRuntimeEnv()
const useLocalDev = runtimeEnv === 'develop'
const releaseBase = RELEASE_API_BASE.trim().replace(/\/+$/, '')
const apiBase = useLocalDev
  ? `http://${LOCAL_DEV_HOST}`
  : (/^https:\/\/[^/]+$/i.test(releaseBase) ? releaseBase : '')

const config = {
  useLocalDev,
  API_BASE: apiBase,
  WS_BASE: apiBase.replace(/^http/i, 'ws'),
  uploadTimeout: 300000,
  requestTimeout: 15000,
  enableUsageTracking: runtimeEnv !== 'develop',
  debugNetwork: runtimeEnv === 'develop'
}

module.exports = config
