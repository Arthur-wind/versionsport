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

  function set(nextUser, options = {}) {
    const resolvedUserId = Number((nextUser && nextUser.id) || 0)
    const previous = user && user.id === resolvedUserId ? user : null
    const nextToken = options.token || (previous ? token : '')
    if (!Number.isInteger(resolvedUserId) || resolvedUserId <= 0 || typeof nextToken !== 'string' || !nextToken.trim()) {
      return null
    }

    const rawAvatarUrl = nextUser.avatar_url !== undefined
      ? nextUser.avatar_url || ''
      : nextUser.avatarUrl || (previous && previous.avatar_url) || ''
    const normalizedUser = {
      ...previous,
      ...nextUser,
      id: resolvedUserId,
      avatar_url: rawAvatarUrl,
      avatarUrl: resolveAvatarUrl(rawAvatarUrl)
    }

    if (options.persist !== false) {
      try {
        storage.set(storageKey, { apiBase, token: nextToken, user: normalizedUser })
      } catch (error) {
        // 新凭证必须先保存成功。同一会话的资料已经在服务端生效，仍应在本次使用中同步。
        if (!previous || nextToken !== token) throw new Error('无法保存登录信息，请检查存储空间后重试')
      }
    }
    token = nextToken
    user = normalizedUser
    loaded = true
    return normalizedUser
  }

  function load() {
    if (loaded) return
    loaded = true

    let saved
    try {
      saved = storage.get(storageKey)
    } catch (error) {
      // 临时读取失败时按未登录启动，不覆盖可能仍有效的缓存。
      return
    }
    if (!saved) return
    if (saved.apiBase !== apiBase || !set(saved.user, { token: saved.token, persist: false })) clear()
  }

  function restore() {
    load()
    return user
  }

  function clear() {
    token = ''
    user = null
    loaded = true
    try {
      storage.remove(storageKey)
    } catch (error) {
      // 无法删除时覆盖旧凭证，避免下次启动恢复已退出的会话。
      try {
        storage.set(storageKey, '')
      } catch (writeError) {
        return false
      }
    }
    return true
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
