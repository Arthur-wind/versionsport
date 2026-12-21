const test = require('node:test')
const assert = require('node:assert/strict')
const foods = require('../utils/foods.js')
const { searchFoods } = require('../utils/food-search.js')

function nutrients(query) {
  const [food] = searchFoods(query)
  return [food.kcalPer100g, food.proteinPer100g, food.carbsPer100g, food.fatPer100g]
}

test('食物库明确区分克数与未知值，每种食物保留营养素来源', () => {
  for (const food of foods) {
    assert.ok(food.nutrientSource, food.name)
    const grams = [food.proteinPer100g, food.carbsPer100g, food.fatPer100g]
    for (const g of grams) {
      assert.ok(g === null || (Number.isFinite(g) && g >= 0 && g <= 100), food.name)
    }
    if (food.source.startsWith('FDC-')) {
      assert.equal(food.nutrientSource, food.source)
      assert.ok(grams.every(Number.isFinite), food.name)
    }
  }
})

test('搜索别名和拼音保留原始精度，明确为零的成分按零返回', () => {
  assert.deepEqual(nutrients('鸡蛋'), [155, 12.58, 1.12, 10.61])
  assert.deepEqual(nutrients('jxr'), [165, 31.02, 0, 3.57])
  assert.deepEqual(nutrients('橄榄油'), [884, 0, 0, 100])
  assert.deepEqual(nutrients('黑咖啡'), [1, 0.12, 0, 0.02])
})

test('国内食物沿用原热量并区分营养来源，三项参考值齐全', () => {
  assert.deepEqual(nutrients('白米饭'), [116, 2.6, 25.9, 0.3])
  assert.equal(foods[0].source, '广州市卫健委')
  assert.equal(foods[0].nutrientSource, '中国食物成分表第6版')
  assert.deepEqual(nutrients('白馒头'), [223, 7, 47, 1.1])
  assert.deepEqual(nutrients('白粥'), [46, 1.1, 9.9, 0.3])
  assert.deepEqual(nutrients('牛奶'), [54, 3, 3.4, 3.2])
  assert.deepEqual(nutrients('豆浆'), [31, 3, 1.2, 1.6])
  assert.deepEqual(nutrients('嫩豆腐'), [57, 6.2, 2.6, 2.5])
  assert.deepEqual(nutrients('黄瓜'), [15, 0.8, 2.4, 0.2])
  assert.deepEqual(nutrients('番茄'), [19, 0.9, 3.5, 0.2])
})
