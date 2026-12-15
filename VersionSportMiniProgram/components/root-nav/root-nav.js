const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')

const tabs = [
  {
    key: 'index',
    label: '首页',
    route: ROOT_ROUTES.index,
    icon: '/images/ui/home.svg'
  },
  {
    key: 'exercise',
    label: '运动',
    route: ROOT_ROUTES.exercise,
    icon: '/images/ui/sport.svg'
  },
  {
    key: 'energy',
    label: '热量',
    route: ROOT_ROUTES.energy,
    icon: '/images/ui/meal.svg'
  },
  {
    key: 'profile',
    label: '我的',
    route: ROOT_ROUTES.profile,
    icon: '/images/ui/person.svg'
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
