const { shiftDay } = require('./energy.js')

const nutrients = [
  { key: 'protein', label: '蛋白质' },
  { key: 'carbs', label: '碳水' },
  { key: 'fat', label: '脂肪' }
]
const metrics = [{ key: 'kcal', label: '热量' }, ...nutrients]

function hasReference(food) {
  return !!food && nutrients.some(({ key }) => Number.isFinite(food[key + 'Per100g']))
}

function serving(food, grams) {
  const result = {}
  if (!hasReference(food)) return result
  for (const { key } of nutrients) {
    if (!Number.isFinite(food[key + 'Per100g'])) continue
    // 每百克保留至 0.001 克，食用量以 0.01 克为单位，最终每份舍入到 0.1 克。
    const per100 = Math.round(food[key + 'Per100g'] * 1000)
    result[key + '_g'] = Math.round(per100 * Math.round(Number(grams) * 100) / 1000000) / 10
  }
  return result
}

function copyNutrients(item) {
  const result = {}
  for (const { key } of nutrients) {
    const field = key + '_g'
    if (item[field] != null) result[field] = Number(item[field])
  }
  return result
}

function manualNutrients(form) {
  const result = {}
  for (const { key, label } of nutrients) {
    const field = key + '_g'
    if (form.food && Number.isFinite(form.food[key + 'Per100g'])) continue
    if (form[field] == null || form[field] === '') continue
    if (!/^\d{1,4}(\.\d)?$/.test(form[field])) {
      throw new Error(label + '需为 0 到 9999.9 克，最多一位小数')
    }
    result[field] = Number(form[field])
  }
  return result
}

// 不用热量反推营养素。复用、改餐次也不为历史记录补写新参考值。
function summaryFor(items) {
  const result = { item_count: items.length }
  for (const { key } of nutrients) {
    const field = key + '_g'
    const known = items.filter(item => item[field] != null)
    result[key + '_count'] = known.length
    result[field] = known.length
      ? known.reduce((sum, item) => sum + Math.round(Number(item[field]) * 10), 0) / 10
      : null
  }
  return result
}

function nutrientRows(summary) {
  return nutrients.map(({ key, label }) => {
    const value = summary[key + '_g']
    const count = summary[key + '_count']
    return {
      key, label, value: value == null ? '—' : Number(value),
      coverage: count ? (count === summary.item_count ? '全部已记' : '已记 ' + count + '/' + summary.item_count + ' 项') : '未记录'
    }
  })
}

function nutrientText(items) {
  const summary = summaryFor(items)
  const rows = nutrientRows(summary)
  if (rows.every(row => row.value === '—')) return ''
  const partial = nutrients.some(({ key }) => summary[key + '_count'] < items.length)
  return (partial ? '部分数据 · ' : '') + rows.filter(row => row.value !== '—')
    .map(row => row.label + ' ' + row.value + 'g').join('  ')
}

function weekView(days, end, key) {
  if (!Array.isArray(days) || days.length !== 7 || days.some((day, i) => day.date !== shiftDay(end, i - 6))) {
    throw new Error('趋势日期不匹配')
  }
  const columns = days.map(day => {
    const n = day.nutrition
    const raw = key === 'kcal' ? day.intake_kcal : n[key + '_g']
    const value = raw == null ? null : Number(raw)
    const partial = key !== 'kcal' && value !== null && n[key + '_count'] < n.item_count
    return { date: day.date, label: day.date.slice(5).replace('-', '/'), value, partial }
  })
  const known = columns.filter(col => col.value !== null)
  const complete = known.filter(col => !col.partial)
  const max = Math.max(1, ...known.map(col => col.value))
  const total = complete.reduce((sum, col) => sum + Math.round(col.value * 10), 0)
  return {
    unit: key === 'kcal' ? '千卡' : '克',
    count: complete.length, average: complete.length ? Math.round(total / complete.length) / 10 : '—',
    hasPartial: known.length > complete.length,
    columns: columns.map(col => ({
      ...col, height: col.value > 0 ? Math.max(3, Math.round(col.value / max * 100)) : 0
    }))
  }
}

module.exports = {
  nutrients, metrics, hasReference, serving, copyNutrients, manualNutrients, summaryFor,
  nutrientRows, nutrientText, weekView
}
