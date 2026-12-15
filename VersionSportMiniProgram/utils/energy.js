// 记录日按北京时间划分，避免设备时区和夏令时改变日期。
const DAY = 86400000
const meals = [
  { key: 'breakfast', label: '早餐' },
  { key: 'lunch', label: '午餐' },
  { key: 'dinner', label: '晚餐' },
  { key: 'snack', label: '加餐' }
]

function chinaTime() {
  return new Date(Date.now() + 8 * 3600000)
}

function today() {
  return chinaTime().toISOString().slice(0, 10)
}

function shiftDay(day, offset) {
  return new Date(Date.parse(day + 'T00:00:00Z') + offset * DAY).toISOString().slice(0, 10)
}

function dateLabel(day, year = false) {
  const date = new Date(day + 'T00:00:00Z')
  return (year ? date.getUTCFullYear() + '年' : '') +
    (date.getUTCMonth() + 1) + '月' + date.getUTCDate() + '日  周' + '日一二三四五六'[date.getUTCDay()]
}

function mealGroups(items) {
  return meals.map(meal => {
    const entries = items.filter(item => item.meal_type === meal.key)
    const total = entries.reduce((sum, entry) => sum + Math.round(entry.calories * 10), 0) / 10
    return { ...meal, entries, total }
  })
}

function durationLabel(seconds) {
  const time = Math.round(seconds)
  if (time < 1) return '不足 1 秒'
  return (time >= 60 ? Math.floor(time / 60) + ' 分 ' : '') + (time % 60 ? (time % 60) + ' 秒' : '')
}

module.exports = { chinaTime, today, shiftDay, dateLabel, mealGroups, durationLabel, meals }
