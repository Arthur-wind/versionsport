const test = require('node:test')
const assert = require('node:assert/strict')
const foods = require('../utils/foods.js')
const { categories, searchFoods } = require('../utils/food-search.js')

test('食物库保留标准名称、来源和每百克热量，分类覆盖全部食物', () => {
  assert.equal(categories[0], '全部')
  assert.equal(new Set(foods.map(food => food.name)).size, foods.length)
  assert.deepEqual(searchFoods('  '), foods)
  for (const category of categories.slice(1)) {
    const results = searchFoods('', category)
    assert.ok(results.length > 0, category)
    assert.deepEqual(results, foods.filter(food => food.category === category))
  }
  for (const food of foods) {
    assert.ok(categories.slice(1).includes(food.category), food.name)
    assert.ok(food.source && Number.isInteger(food.kcalPer100g) && food.kcalPer100g >= 0, food.name)
    assert.equal(searchFoods(food.name)[0], food)
  }
  assert.equal(searchFoods('米饭')[0].kcalPer100g, 116)
  assert.equal(searchFoods('西兰花')[0].source, 'FDC-169967')
  assert.equal(searchFoods('西兰花')[0].kcalPer100g, 35)
})

test('中文名称和别名搜索优先精确命中，返回原始食物且每项只出现一次', () => {
  assert.equal(searchFoods(' 白 米 饭 ')[0], foods[0])
  assert.equal(searchFoods('鸡蛋')[0].name, '水煮蛋（去壳）')
  assert.ok(searchFoods('鸡蛋').some(food => food.name === '鸡蛋面（煮熟）'))
  assert.equal(searchFoods('番茄')[0].name, '西红柿（生）')
  assert.equal(searchFoods('西红柿(生)')[0], searchFoods('番茄')[0])
  assert.equal(searchFoods('地瓜')[0].name, '烤红薯（去皮）')
  assert.equal(searchFoods('玉米').length, 1)
  assert.deepEqual(searchFoods('不存在的食物'), [])
})

test('可按拼音片段、首字母和别名拼音搜索，不区分大小写与空格', () => {
  for (const [keyword, expected] of [
    ['MI fan', '米饭'], ['bMf', '米饭'], ['FAN QIE', '西红柿（生）'],
    ['xhs', '西红柿（生）'], ['JX R', '烤鸡胸肉（去皮）'],
    ['qiyiguo', '绿心猕猴桃'], ['lü xin', '绿心猕猴桃'], ['LVXIN', '绿心猕猴桃']
  ]) {
    assert.equal(searchFoods(keyword)[0].name, expected, keyword)
  }
})

test('分类和搜索词可以叠加，清空后恢复原先顺序', () => {
  assert.deepEqual(searchFoods('鸡蛋', '主食').map(food => food.name), ['鸡蛋面（煮熟）'])
  assert.deepEqual(searchFoods('鸡蛋', '水果'), [])
  assert.equal(searchFoods('jd', '肉蛋')[0].name, '水煮蛋（去壳）')
  assert.deepEqual(searchFoods(), foods)
})
