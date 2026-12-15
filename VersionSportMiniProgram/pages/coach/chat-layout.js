function navigationMetrics() {
  const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
  const statusBarHeight = Number(info.statusBarHeight) || 20
  const capsule = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect()
  const hasCapsule = capsule && capsule.height > 0 && capsule.left > 0
  return {
    statusBarHeight,
    navBarHeight: hasCapsule ? Math.max(44, capsule.height + 2 * (capsule.top - statusBarHeight)) : 44,
    capsuleWidth: hasCapsule ? info.windowWidth - capsule.left + 8 : 104
  }
}

function messageTime(value, previous) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const day = date.toDateString()
  if (previous && previous.toDateString() === day && date - previous < 5 * 60000) return ''
  const time = [date.getHours(), date.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':')
  if (new Date().toDateString() === day) return time
  return (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + time
}

function avatarFor(user) {
  const source = user.avatarUrl || user.avatar_url
  const name = String(user.username || user.nickname || '我').trim()
  return {
    avatarUrl: source && source !== '/images/icons/default.png' ? getApp().resolveAvatarUrl(source) : '',
    initial: Array.from(name)[0] || '我'
  }
}

function goBack() {
  wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/index/index' }) })
}

function keyboardChanged(event) {
  const height = Math.max(0, Number(event.detail.height || 0))
  if (height === this.data.keyboardHeight) return
  this.setData({ keyboardHeight: height }, () => {
    if (height) this.scrollToBottom()
  })
}

function keyboardClosed() {
  this.setData({ keyboardHeight: 0 })
}

function scrollToBottom() {
  this.setData({ scrollIntoView: '' }, () => this.setData({ scrollIntoView: 'chat-end' }))
}

module.exports = { navigationMetrics, avatarFor, messageTime, goBack, keyboardChanged, keyboardClosed, scrollToBottom }
