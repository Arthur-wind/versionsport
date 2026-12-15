function installMiniProgramRuntime() {
  const captured = {
    pages: [],
    components: [],
    apps: []
  }

  const appStub = {
    globalData: {
      userId: 0,
      sessionToken: '',
      isLoggedIn: false,
      userInfo: null,
      avatarUrl: '/images/icons/default.png',
      defaultAvatar: '/images/icons/default.png',
      currentExercise: 'squat'
    },
    isLoggedIn() {
      return false
    },
    async loadUserProfile() {
      return null
    },
    applyUserSession() {
      return null
    },
    startUserSession() {
      return null
    },
    resolveAvatarUrl(url) {
      return url || '/images/icons/default.png'
    },
    async trackUsage() {
      return false
    },
    trackPageView() {
      return Promise.resolve(false)
    }
  }

  global.Page = (definition) => {
    captured.pages.push(definition)
    return definition
  }
  global.Component = (definition) => {
    captured.components.push(definition)
    return definition
  }
  global.App = (definition) => {
    captured.apps.push(definition)
    return definition
  }
  global.getApp = () => appStub
  global.getCurrentPages = () => []

  return { captured, appStub }
}

module.exports = {
  installMiniProgramRuntime
}
