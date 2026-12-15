const config = require('../utils/config.js')
const { resolveAvatarUrl } = require('../utils/media.js')

const SESSION_STORAGE_KEY = 'versionsportSession'

// 会话状态与持久化唯一来源。globalData 只是兼容镜像，不再直接读写 token。
function createSessionStore({ storage, apiBase = config.API_BASE, storageKey = SESSION_STORAGE_KEY } = {}) {
  if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function' || typeof storage.remove !== 'function') {
    throw new Error('session store requires a storage adapter')
  }

  let token = ''
  let user = null
  let loaded = false

  function persist() {
    if (!token || !user) return
    storage.set(storageKey, { apiBase, token, user })
  }

  function set(nextUser, options = {}) {
    const resolvedUserId = Number((nextUser && nextUser.id) || 0)
    const currentUserId = user ? user.id : 0
    const nextToken = options.token || (currentUserId === resolvedUserId ? token : '')
    if (!Number.isInteger(resolvedUserId) || resolvedUserId <= 0 || typeof nextToken !== 'string' || !nextToken.trim()) {
      return null
    }

    const rawAvatarUrl = (nextUser && (nextUser.avatar_url || nextUser.avatarUrl)) || ''
    const normalizedUser = {
      ...(currentUserId === resolvedUserId && user ? user : null),
      ...(nextUser || {}),
      id: resolvedUserId,
      avatar_url: rawAvatarUrl,
      avatarUrl: resolveAvatarUrl(rawAvatarUrl)
    }

    token = nextToken
    user = normalizedUser
    loaded = true
    if (options.persist !== false) persist()
    return normalizedUser
  }

  function load() {
    if (loaded) return
    loaded = true

    const saved = storage.get(storageKey)
    if (!saved || saved.apiBase !== apiBase) {
      storage.remove(storageKey)
      return
    }

    const restored = set(saved.user, { token: saved.token, persist: false })
    if (!restored) storage.remove(storageKey)
  }

  function restore() {
    load()
    return user
  }

  function clear() {
    token = ''
    user = null
    loaded = true
    storage.remove(storageKey)
  }

  function getToken() {
    load()
    return token
  }

  function getUserId() {
    load()
    return user ? user.id : 0
  }

  function getUser() {
    load()
    return user
  }

  function isLoggedIn() {
    load()
    return !!token && !!user
  }

  function isTokenCurrent(value) {
    load()
    return !!value && value === token
  }

  return {
    apiBase,
    storageKey,
    set,
    restore,
    clear,
    getToken,
    getUserId,
    getUser,
    isLoggedIn,
    isTokenCurrent
  }
}

const wxStorage = {
  get(key) {
    return wx.getStorageSync(key)
  },
  set(key, value) {
    wx.setStorageSync(key, value)
  },
  remove(key) {
    wx.removeStorageSync(key)
  }
}

const defaultSession = createSessionStore({
  storage: wxStorage,
  apiBase: config.API_BASE
})

module.exports = Object.assign(defaultSession, {
  SESSION_STORAGE_KEY,
  createSessionStore
})
