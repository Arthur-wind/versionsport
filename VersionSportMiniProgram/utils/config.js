const FORCE_LOCAL_DEV = false
const LOCAL_DEV_HOST = '10.237.191.18:8001'
const PROD_DOMAIN = 'yzfyz.beikun.world'
const PROD_API_BASE = `https://${PROD_DOMAIN}`
const PROD_WS_BASE = `wss://${PROD_DOMAIN}`

function resolveRuntimeEnv() {
  try {
    const info = wx.getAccountInfoSync && wx.getAccountInfoSync()
    return (info && info.miniProgram && info.miniProgram.envVersion) || 'release'
  } catch (error) {
    return 'release'
  }
}

const runtimeEnv = resolveRuntimeEnv()
const useLocalDev = FORCE_LOCAL_DEV && runtimeEnv === 'develop'

const config = {
  runtimeEnv,
  useLocalDev,
  legalDomain: PROD_DOMAIN,
  API_BASE: useLocalDev ? `http://${LOCAL_DEV_HOST}` : PROD_API_BASE,
  WS_BASE: useLocalDev ? `ws://${LOCAL_DEV_HOST}` : PROD_WS_BASE,
  uploadTimeout: 300000,
  requestTimeout: 15000,
  healthCheckTimeout: 5000,
  enableUsageTracking: runtimeEnv !== 'develop',
  debugNetwork: runtimeEnv === 'develop',
  serverUnreachable: false,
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
