const config = require('./config.js')

const DEFAULT_AVATAR = '/images/icons/default.png'

function resolveMediaUrl(url) {
  const value = String(url || '').trim()
  if (!value) return ''
  if (/^https?:\/\//.test(value)) return value
  if (value.startsWith('/images/')) return value
  const normalized = value.startsWith('/') ? value : `/${value}`
  return `${config.API_BASE}${normalized}`
}

function resolveAvatarUrl(url, defaultAvatar = DEFAULT_AVATAR) {
  const value = String(url || '').trim()
  if (!value) return defaultAvatar
  if (/^https?:\/\//.test(value)) return value
  if (value.startsWith('wxfile://') || value.startsWith('file://') || value.startsWith('data:')) return value
  if (value.startsWith('/images/')) return value
  const normalized = value.startsWith('/') ? value : `/${value}`
  return `${config.API_BASE}${normalized}`
}

function withAvatarUrl(user) {
  if (!user) return null
  return { ...user, avatarUrl: resolveAvatarUrl(user.avatar_url || user.avatarUrl) }
}

module.exports = {
  DEFAULT_AVATAR,
  resolveMediaUrl,
  resolveAvatarUrl,
  withAvatarUrl
}
