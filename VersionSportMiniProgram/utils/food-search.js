const foods = require('./foods.js')

const categories = ['全部', '主食', '肉蛋', '奶豆', '蔬菜', '水果', '其他']

function normalize(text) {
  return String(text || '').toLowerCase().replace(/ü/g, 'v').replace(/[\s()（）'’-]/g, '')
}

// 仅在加载食物库时建立索引。各检索词独立匹配，避免把相邻别名拼成一个词。
const index = foods.map(food => {
  const terms = [food.name, ...food.aliases].map(normalize)
  for (const spelling of food.spellings) {
    const initials = spelling.split(' ').map(part => part[0]).join('')
    terms.push(normalize(spelling), initials)
  }
  return { food, terms }
})

function searchFoods(query = '', category = '全部') {
  const key = normalize(query)
  const exact = []
  const partial = []
  for (const { food, terms } of index) {
    if (category !== '全部' && food.category !== category) continue
    if (!key || terms.includes(key)) exact.push(food)
    else if (terms.some(term => term.includes(key))) partial.push(food)
  }
  return exact.concat(partial)
}

module.exports = { categories, searchFoods }
