function createMemoryStorage() {
  const data = new Map()
  return {
    data,
    get(key) {
      return data.has(key) ? data.get(key) : ''
    },
    set(key, value) {
      data.set(key, value)
    },
    remove(key) {
      data.delete(key)
    }
  }
}

function installWxStub(options = {}) {
  const storage = options.storage || createMemoryStorage()
  const calls = {
    requests: [],
    uploads: [],
    toasts: [],
    modals: [],
    navigations: []
  }

  const wx = {
    getAccountInfoSync() {
      return { miniProgram: { envVersion: options.envVersion || 'develop' } }
    },
    getStorageSync(key) {
      return storage.get(key)
    },
    setStorageSync(key, value) {
      storage.set(key, value)
    },
    removeStorageSync(key) {
      storage.remove(key)
    },
    request(opts) {
      calls.requests.push(opts)
      if (options.onRequest) options.onRequest(opts)
    },
    uploadFile(opts) {
      calls.uploads.push(opts)
      if (options.onUpload) options.onUpload(opts)
    },
    showToast(opts) {
      calls.toasts.push(opts)
    },
    showModal(opts) {
      calls.modals.push(opts)
    },
    showActionSheet(opts) {
      if (options.onActionSheet) options.onActionSheet(opts)
    },
    navigateTo(opts) {
      calls.navigations.push({ type: 'navigateTo', opts })
    },
    navigateBack(opts) {
      calls.navigations.push({ type: 'navigateBack', opts })
    },
    redirectTo(opts) {
      calls.navigations.push({ type: 'redirectTo', opts })
    },
    reLaunch(opts) {
      calls.navigations.push({ type: 'reLaunch', opts })
    },
    setNavigationBarTitle() {},
    showLoading() {},
    hideLoading() {},
    stopPullDownRefresh() {},
    previewImage() {},
    chooseImage() {},
    chooseVideo() {},
    getWindowInfo() {
      return { statusBarHeight: 20, windowWidth: 375, windowHeight: 667 }
    },
    getSystemInfoSync() {
      return { statusBarHeight: 20, windowWidth: 375, windowHeight: 667 }
    },
    getMenuButtonBoundingClientRect() {
      return { top: 24, height: 32, left: 281 }
    },
    getFileSystemManager() {
      return { unlink() {}, writeFileSync() {} }
    },
    env: { USER_DATA_PATH: '/tmp/versionsport' },
    connectSocket() {
      return { onOpen() {}, onClose() {}, onError() {}, onMessage() {} }
    },
    getRecorderManager() {
      return {}
    },
    createInnerAudioContext() {
      return {}
    }
  }

  global.wx = wx
  return { wx, storage, calls }
}

module.exports = {
  createMemoryStorage,
  installWxStub
}
