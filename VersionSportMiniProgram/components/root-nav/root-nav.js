const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')

const tabs = [
  {
    key: 'index',
    label: '首页',
    route: ROOT_ROUTES.index,
    icon: '/images/icons/home_page.png'
  },
  {
    key: 'exercise',
    label: '运动',
    route: ROOT_ROUTES.exercise,
    icon: '/images/icons/sport.png'
  },
  {
    key: 'profile',
    label: '我的',
    route: ROOT_ROUTES.profile,
    icon: '/images/icons/user.png'
  }
]

Component({
  properties: {
    current: {
      type: String,
      value: 'index'
    }
  },

  data: {
    tabs
  },

  methods: {
    onTap(event) {
      const key = event.currentTarget.dataset.key
      const target = tabs.find((item) => item.key === key)
      if (!target || key === this.data.current) return
      openRootPage(target.route)
    }
  }
})