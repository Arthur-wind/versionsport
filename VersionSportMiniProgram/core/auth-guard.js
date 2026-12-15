// 管理端页面共用的身份校验：未登录去登录页，非管理员提示后返回上一页。
async function requireAdmin(deniedMessage) {
  const app = getApp()
  if (!app.isLoggedIn || !app.isLoggedIn()) {
    wx.showToast({ title: '请先登录', icon: 'none' })
    setTimeout(() => wx.navigateTo({ url: '/pages/login/login' }), 250)
    return null
  }

  const user = await app.loadUserProfile(true) || (app.globalData && app.globalData.userInfo) || null
  if (!user || user.role !== 'admin') {
    wx.showModal({
      title: '无权限',
      content: deniedMessage || '只有管理员可以访问该页面。',
      showCancel: false,
      success: () => wx.navigateBack({ delta: 1 })
    })
    return null
  }
  return user
}

module.exports = {
  requireAdmin
}
