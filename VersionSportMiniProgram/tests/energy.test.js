const test = require('node:test')
const assert = require('node:assert/strict')
const {
  chinaTime,
  today,
  shiftDay,
  dateLabel,
  mealGroups,
  durationLabel,
  meals
} = require('../utils/energy.js')

test('日期按北京时间工具函数计算', () => {
  assert.equal(shiftDay('2026-03-01', -1), '2026-02-28')
  assert.equal(shiftDay('2026-01-01', 1), '2026-01-02')
  assert.equal(dateLabel('2026-01-01'), '1月1日  周四')
  assert.equal(dateLabel('2026-01-01', true), '2026年1月1日  周四')
  assert.match(today(), /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(today(), chinaTime().toISOString().slice(0, 10))
})

test('meals 保持固定餐次顺序', () => {
  assert.deepEqual(meals.map((meal) => meal.key), ['breakfast', 'lunch', 'dinner', 'snack'])
})

test('mealGroups 按餐次分组并保留一位小数', () => {
  const groups = mealGroups([
    { meal_type: 'breakfast', calories: 100.04 },
    { meal_type: 'breakfast', calories: 50.06 },
    { meal_type: 'snack', calories: 12.34 }
  ])

  assert.deepEqual(groups.map((group) => group.key), ['breakfast', 'lunch', 'dinner', 'snack'])
  assert.equal(groups[0].entries.length, 2)
  assert.equal(groups[0].total, 150.1)
  assert.equal(groups[1].entries.length, 0)
  assert.equal(groups[1].total, 0)
  assert.equal(groups[3].total, 12.3)
})

test('durationLabel 输出中文时长', () => {
  assert.equal(durationLabel(0), '不足 1 秒')
  assert.equal(durationLabel(45), '45 秒')
  assert.equal(durationLabel(75), '1 分 15 秒')
  assert.equal(durationLabel(125), '2 分 5 秒')
})
