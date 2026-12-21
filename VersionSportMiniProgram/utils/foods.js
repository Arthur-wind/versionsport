// 每 100 克可食部分依次列出热量（千卡）、蛋白质、碳水化合物、脂肪（克）。
// null 表示未核实，0 为已知值。饮品按克计，调味和额外用油需另计。
// source 保留原热量来源。宏量营养素来源不同时单列 nutrientSource，详见 docs/food-sources.md。
// 拼音用空格分隔音节，便于同时匹配全拼和首字母。别名仅参与检索，记录保存标准名称。
function food(name, nutrients, source, category, pinyin, aliases = {}, nutrientSource = source) {
  const [kcalPer100g, proteinPer100g, carbsPer100g, fatPer100g] = nutrients
  return {
    name, kcalPer100g, proteinPer100g, carbsPer100g, fatPer100g,
    source, nutrientSource, category,
    aliases: Object.keys(aliases),
    spellings: [pinyin, ...Object.values(aliases)]
  }
}

module.exports = [
  food('米饭', [116, 2.6, 25.9, 0.3], '广州市卫健委', '主食', 'mi fan', { 白米饭: 'bai mi fan', 大米饭: 'da mi fan', 白饭: 'bai fan' }, '中国食物成分表第6版'),
  food('馒头', [223, 7, 47, 1.1], '广州市卫健委', '主食', 'man tou', { 白馒头: 'bai man tou' }, '中国医药信息查询平台'),
  food('米粥', [46, 1.1, 9.9, 0.3], '北京市卫健委', '主食', 'mi zhou', { 白粥: 'bai zhou', 稀饭: 'xi fan', 大米粥: 'da mi zhou' }, '中国食物成分表第6版（粳米粥）'),
  food('燕麦片（干）', [379, 13.15, 67.7, 6.52], 'FDC-173904', '主食', 'yan mai pian gan', { 麦片: 'mai pian' }),
  food('烤红薯（去皮）', [90, 2.01, 20.71, 0.15], 'FDC-168483', '主食', 'kao hong shu qu pi', { 烤地瓜: 'kao di gua', 番薯: 'fan shu' }),
  food('水煮蛋（去壳）', [155, 12.58, 1.12, 10.61], 'FDC-173424', '肉蛋', 'shui zhu dan qu ke', { 鸡蛋: 'ji dan', 水煮鸡蛋: 'shui zhu ji dan', 白煮蛋: 'bai zhu dan' }),
  food('烤鸡胸肉（去皮）', [165, 31.02, 0, 3.57], 'FDC-171477', '肉蛋', 'kao ji xiong rou qu pi', { 鸡胸肉: 'ji xiong rou', 鸡肉: 'ji rou' }),
  food('南豆腐', [57, 6.2, 2.6, 2.5], 'WS/T 557—2017', '奶豆', 'nan dou fu', { 嫩豆腐: 'nen dou fu' }, '商洛学院南北豆腐对照表'),
  food('牛奶', [54, 3, 3.4, 3.2], '中国食物成分表第6版', '奶豆', 'niu nai', { 纯牛奶: 'chun niu nai' }),
  food('豆浆', [31, 3, 1.2, 1.6], '中国食物成分表第6版', '奶豆', 'dou jiang', { 黄豆浆: 'huang dou jiang' }),
  food('全脂原味酸奶', [61, 3.47, 4.66, 3.25], 'FDC-171284', '奶豆', 'quan zhi yuan wei suan nai', { 酸奶: 'suan nai', 全脂酸奶: 'quan zhi suan nai' }),
  food('黄瓜（生）', [15, 0.8, 2.4, 0.2], 'WS/T 557—2017', '蔬菜', 'huang gua sheng', { 青瓜: 'qing gua' }, '南航校医院《膳食营养指南》'),
  food('西红柿（生）', [19, 0.9, 3.5, 0.2], 'WS/T 557—2017', '蔬菜', 'xi hong shi sheng', { 番茄: 'fan qie' }, '南航校医院《膳食营养指南》'),
  food('苹果（带皮）', [52, 0.26, 13.81, 0.17], 'FDC-171688', '水果', 'ping guo dai pi'),
  food('香蕉（去皮）', [89, 1.09, 22.84, 0.33], 'FDC-173944', '水果', 'xiang jiao qu pi'),

  food('糙米饭（长粒）', [123, 2.74, 25.58, 0.97], 'FDC-169704', '主食', 'cao mi fan chang li'),
  food('全麦面包', [252, 12.45, 42.71, 3.5], 'FDC-172688', '主食', 'quan mai mian bao', { 全麦吐司: 'quan mai tu si' }),
  food('水煮甜玉米粒', [96, 3.41, 20.98, 1.5], 'FDC-169999', '主食', 'shui zhu tian yu mi li', { 玉米: 'yu mi', 甜玉米: 'tian yu mi' }),
  food('水煮土豆（去皮）', [86, 1.71, 20.01, 0.1], 'FDC-170440', '主食', 'shui zhu tu dou qu pi', { 马铃薯: 'ma ling shu' }),
  food('鸡蛋面（煮熟）', [138, 4.54, 25.16, 2.07], 'FDC-169762', '主食', 'ji dan mian zhu shu', { 面条: 'mian tiao' }),
  food('烤牛里脊（瘦肉）', [198, 30.7, 0, 8.32], 'FDC-170641', '肉蛋', 'kao niu li ji shou rou', { 牛肉: 'niu rou', 菲力牛排: 'fei li niu pai' }),
  food('烤猪里脊（瘦肉）', [143, 26.17, 0, 3.51], 'FDC-168250', '肉蛋', 'kao zhu li ji shou rou', { 猪肉: 'zhu rou', 瘦猪肉: 'shou zhu rou' }),
  food('烤三文鱼（养殖大西洋鲑）', [206, 22.1, 0, 12.35], 'FDC-175168', '肉蛋', 'kao san wen yu yang zhi da xi yang gui', { 三文鱼: 'san wen yu', 鲑鱼: 'gui yu' }),
  food('虾仁（熟）', [99, 23.98, 0.2, 0.28], 'FDC-175180', '肉蛋', 'xia ren shu', { 熟虾: 'shu xia' }),
  food('脱脂牛奶', [35, 3.37, 4.86, 0.18], 'FDC-173432', '奶豆', 'tuo zhi niu nai', { 脱脂奶: 'tuo zhi nai' }),
  food('水煮毛豆仁', [141, 12.35, 11.05, 6.4], 'FDC-169283', '奶豆', 'shui zhu mao dou ren', { 毛豆: 'mao dou', 青大豆: 'qing da dou' }),
  food('水煮西兰花', [35, 2.38, 7.18, 0.41], 'FDC-169967', '蔬菜', 'shui zhu xi lan hua', { 西蓝花: 'xi lan hua', 绿花椰菜: 'lv hua ye cai' }),
  food('水煮小白菜', [12, 1.56, 1.78, 0.16], 'FDC-170391', '蔬菜', 'shui zhu xiao bai cai', { 青梗菜: 'qing geng cai', 上海青: 'shang hai qing' }),
  food('水煮菠菜', [23, 2.97, 3.75, 0.26], 'FDC-168463', '蔬菜', 'shui zhu bo cai'),
  food('胡萝卜（生）', [41, 0.93, 9.58, 0.24], 'FDC-170393', '蔬菜', 'hu luo bo sheng', { 胡罗卜: 'hu luo bo' }),
  food('球生菜（生）', [14, 0.9, 2.97, 0.14], 'FDC-169248', '蔬菜', 'qiu sheng cai sheng', { 冰山生菜: 'bing shan sheng cai' }),
  food('橙子（去皮）', [47, 0.94, 11.75, 0.12], 'FDC-169097', '水果', 'cheng zi qu pi', { 甜橙: 'tian cheng' }),
  food('西瓜瓤', [30, 0.61, 7.55, 0.15], 'FDC-167765', '水果', 'xi gua rang', { 西瓜: 'xi gua' }),
  food('绿心猕猴桃', [61, 1.14, 14.66, 0.52], 'FDC-168153', '水果', 'lv xin mi hou tao', { 奇异果: 'qi yi guo' }),
  food('草莓', [32, 0.67, 7.68, 0.3], 'FDC-167762', '水果', 'cao mei'),
  food('蓝莓', [57, 0.74, 14.49, 0.33], 'FDC-171711', '水果', 'lan mei'),
  food('核桃仁', [654, 15.23, 13.71, 65.21], 'FDC-170187', '其他', 'he tao ren', { 核桃: 'he tao' }),
  food('烤花生仁（无盐）', [587, 24.35, 21.26, 49.66], 'FDC-173806', '其他', 'kao hua sheng ren wu yan', { 花生米: 'hua sheng mi' }),
  food('橄榄油', [884, 0, 0, 100], 'FDC-171413', '其他', 'gan lan you'),
  food('黑咖啡（现煮）', [1, 0.12, 0, 0.02], 'FDC-171890', '其他', 'hei ka fei xian zhu', { 无糖黑咖啡: 'wu tang hei ka fei' })
]
