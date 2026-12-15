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
  runtimeEnv,
  useLocalDev,
  API_BASE: apiBase,
  WS_BASE: apiBase.replace(/^http/i, 'ws'),
  uploadTimeout: 300000,
  requestTimeout: 15000,
  enableUsageTracking: runtimeEnv !== 'develop',
  debugNetwork: runtimeEnv === 'develop',
  imageQuality: 0.8,
  exerciseTypes: {
    squat: { name: 'Squat', icon: 'S' },
    pushup: { name: 'Pushup', icon: 'P' },
    plank: { name: 'Plank', icon: 'L' },
    lunge: { name: 'Lunge', icon: 'L' },
    jumping_jack: { name: 'Jumping Jack', icon: 'J' },
    shoulder_press: { name: 'Shoulder Press', icon: 'SP' },
    bicep_curl: { name: 'Bicep Curl', icon: 'BC' }
  },
  scoreLevels: {
    excellent: { min: 90, color: '#4CAF50', label: 'Excellent' },
    good: { min: 75, color: '#FF9800', label: 'Good' },
    fair: { min: 60, color: '#FFC107', label: 'Fair' },
    poor: { min: 0, color: '#F44336', label: 'Needs Work' }
  }
}

module.exports = config
