const ROOT_ROUTES = {
  index: '/pages/index/index',
  exercise: '/pages/exercise/exercise',
  energy: '/pages/energy/energy',
  profile: '/pages/profile/profile'
}

const PENDING_ROOT_ROUTE_KEY = 'pendingRootRoute'

function getCurrentRoute() {
  const pages = getCurrentPages()
  const currentPage = pages[pages.length - 1]
  return currentPage ? `/${currentPage.route}` : ''
}

function getPreviousRoute() {
  const pages = getCurrentPages()
  const previousPage = pages.length > 1 ? pages[pages.length - 2] : null
  return previousPage ? `/${previousPage.route}` : ''
}

function consumePendingRootPage() {
  const route = String(wx.getStorageSync(PENDING_ROOT_ROUTE_KEY) || '').trim()
  if (route) wx.removeStorageSync(PENDING_ROOT_ROUTE_KEY)
  return route
}

function openRootPage(url) {
  const target = String(url || '').trim()
  if (!target) return

  const currentRoute = getCurrentRoute()
  if (currentRoute === target) return

  const previousRoute = getPreviousRoute()
  if (previousRoute === target) {
    wx.navigateBack()
    return
  }

  if (currentRoute === ROOT_ROUTES.index) {
    wx.navigateTo({ url: target })
    return
  }

  if (previousRoute === ROOT_ROUTES.index) {
    if (target === ROOT_ROUTES.index) wx.navigateBack()
    else wx.redirectTo({ url: target })
    return
  }

  if (target !== ROOT_ROUTES.index) {
    wx.setStorageSync(PENDING_ROOT_ROUTE_KEY, target)
  }
  wx.reLaunch({ url: ROOT_ROUTES.index })
}

module.exports = {
  ROOT_ROUTES,
  consumePendingRootPage,
  openRootPage
}
