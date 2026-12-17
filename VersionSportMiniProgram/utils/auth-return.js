const { ROOT_ROUTES, openRootPage } = require('./root-nav.js')

// 只接受预定义的业务入口。页面参数不能携带跳转地址或任意查询串。
const destinations = {
  meal: '/pages/energy/meal',
  breakfast: '/pages/energy/meal?type=breakfast',
  lunch: '/pages/energy/meal?type=lunch',
  dinner: '/pages/energy/meal?type=dinner',
  snack: '/pages/energy/meal?type=snack',
  coach: '/pages/coach/coach',
  history: '/pages/history/history',
  plan: '/pages/training-plan/training-plan?tab=plans',
  weight: '/pages/profile-edit/profile-edit',
  profileEdit: '/pages/profile-edit/profile-edit',
  exercise: ROOT_ROUTES.exercise
}

function authIntent(key) {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(destinations, key) ? key : ''
}

function finishAuth(key) {
  const destination = destinations[authIntent(key)]
  if (destination === ROOT_ROUTES.exercise) return openRootPage(destination)
  if (destination) return wx.redirectTo({ url: destination })

  const pages = getCurrentPages()
  const previous = pages[pages.length - 2]
  const delta = previous && previous.route === 'pages/login/login' ? 2 : 1
  if (pages.length > delta) return wx.navigateBack({ delta })
  openRootPage(ROOT_ROUTES.profile)
}

module.exports = { authIntent, finishAuth }
