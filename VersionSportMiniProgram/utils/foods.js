// 每 100 克可食部分的参考热量（千卡）。饮品按克计，调味和额外用油需另计。
// 广州市卫健委 https://kepu.wjw.gz.gov.cn/home/jktt/content/mpost_4568.html
// 北京市卫健委 https://wjw.beijing.gov.cn/bmfw_20143/jkzs/jksh/202411/t20241121_3947159.html
// 《中国食物成分表》第 6 版 https://www.samr.gov.cn/ltb/ysbj/art/2019/art_19b6c04cf3574306b216a25221a540f0.html
// WS/T 557—2017 表 E.1 https://www.nhc.gov.cn/ewebeditor/uploadfile/2017/08/20170811094212876.pdf#page=12
// USDA FoodData Central 的 FDC 编号对应 SR Legacy 中的 fdc_id，能量取 nutrient_id 1008。
// https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_csv_2018-04.zip
// 拼音用空格分隔音节，便于同时匹配全拼和首字母。别名仅参与检索，记录保存标准名称。
function food(name, kcalPer100g, source, category, pinyin, aliases = {}) {
  return {
    name, kcalPer100g, source, category,
    aliases: Object.keys(aliases),
    spellings: [pinyin, ...Object.values(aliases)]
  }
}

module.exports = [
  food('米饭', 116, '广州市卫健委', '主食', 'mi fan', { 白米饭: 'bai mi fan', 大米饭: 'da mi fan', 白饭: 'bai fan' }),
  food('馒头', 223, '广州市卫健委', '主食', 'man tou', { 白馒头: 'bai man tou' }),
  food('米粥', 46, '北京市卫健委', '主食', 'mi zhou', { 白粥: 'bai zhou', 稀饭: 'xi fan', 大米粥: 'da mi zhou' }),
  food('燕麦片（干）', 379, 'FDC-173904', '主食', 'yan mai pian gan', { 麦片: 'mai pian' }),
  food('烤红薯（去皮）', 90, 'FDC-168483', '主食', 'kao hong shu qu pi', { 烤地瓜: 'kao di gua', 番薯: 'fan shu' }),
  food('水煮蛋（去壳）', 155, 'FDC-173424', '肉蛋', 'shui zhu dan qu ke', { 鸡蛋: 'ji dan', 水煮鸡蛋: 'shui zhu ji dan', 白煮蛋: 'bai zhu dan' }),
  food('烤鸡胸肉（去皮）', 165, 'FDC-171477', '肉蛋', 'kao ji xiong rou qu pi', { 鸡胸肉: 'ji xiong rou', 鸡肉: 'ji rou' }),
  food('南豆腐', 57, 'WS/T 557—2017', '奶豆', 'nan dou fu', { 嫩豆腐: 'nen dou fu' }),
  food('牛奶', 54, '中国食物成分表第6版', '奶豆', 'niu nai', { 纯牛奶: 'chun niu nai' }),
  food('豆浆', 31, '中国食物成分表第6版', '奶豆', 'dou jiang', { 黄豆浆: 'huang dou jiang' }),
  food('全脂原味酸奶', 61, 'FDC-171284', '奶豆', 'quan zhi yuan wei suan nai', { 酸奶: 'suan nai', 全脂酸奶: 'quan zhi suan nai' }),
  food('黄瓜（生）', 15, 'WS/T 557—2017', '蔬菜', 'huang gua sheng', { 青瓜: 'qing gua' }),
  food('西红柿（生）', 19, 'WS/T 557—2017', '蔬菜', 'xi hong shi sheng', { 番茄: 'fan qie' }),
  food('苹果（带皮）', 52, 'FDC-171688', '水果', 'ping guo dai pi'),
  food('香蕉（去皮）', 89, 'FDC-173944', '水果', 'xiang jiao qu pi'),

  food('糙米饭（长粒）', 123, 'FDC-169704', '主食', 'cao mi fan chang li'),
  food('全麦面包', 252, 'FDC-172688', '主食', 'quan mai mian bao', { 全麦吐司: 'quan mai tu si' }),
  food('水煮甜玉米粒', 96, 'FDC-169999', '主食', 'shui zhu tian yu mi li', { 玉米: 'yu mi', 甜玉米: 'tian yu mi' }),
  food('水煮土豆（去皮）', 86, 'FDC-170440', '主食', 'shui zhu tu dou qu pi', { 马铃薯: 'ma ling shu' }),
  food('鸡蛋面（煮熟）', 138, 'FDC-169762', '主食', 'ji dan mian zhu shu', { 面条: 'mian tiao' }),
  food('烤牛里脊（瘦肉）', 198, 'FDC-170641', '肉蛋', 'kao niu li ji shou rou', { 牛肉: 'niu rou', 菲力牛排: 'fei li niu pai' }),
  food('烤猪里脊（瘦肉）', 143, 'FDC-168250', '肉蛋', 'kao zhu li ji shou rou', { 猪肉: 'zhu rou', 瘦猪肉: 'shou zhu rou' }),
  food('烤三文鱼（养殖大西洋鲑）', 206, 'FDC-175168', '肉蛋', 'kao san wen yu yang zhi da xi yang gui', { 三文鱼: 'san wen yu', 鲑鱼: 'gui yu' }),
  food('虾仁（熟）', 99, 'FDC-175180', '肉蛋', 'xia ren shu', { 熟虾: 'shu xia' }),
  food('脱脂牛奶', 35, 'FDC-173432', '奶豆', 'tuo zhi niu nai', { 脱脂奶: 'tuo zhi nai' }),
  food('水煮毛豆仁', 141, 'FDC-169283', '奶豆', 'shui zhu mao dou ren', { 毛豆: 'mao dou', 青大豆: 'qing da dou' }),
  food('水煮西兰花', 35, 'FDC-169967', '蔬菜', 'shui zhu xi lan hua', { 西蓝花: 'xi lan hua', 绿花椰菜: 'lv hua ye cai' }),
  food('水煮小白菜', 12, 'FDC-170391', '蔬菜', 'shui zhu xiao bai cai', { 青梗菜: 'qing geng cai', 上海青: 'shang hai qing' }),
  food('水煮菠菜', 23, 'FDC-168463', '蔬菜', 'shui zhu bo cai'),
  food('胡萝卜（生）', 41, 'FDC-170393', '蔬菜', 'hu luo bo sheng', { 胡罗卜: 'hu luo bo' }),
  food('球生菜（生）', 14, 'FDC-169248', '蔬菜', 'qiu sheng cai sheng', { 冰山生菜: 'bing shan sheng cai' }),
  food('橙子（去皮）', 47, 'FDC-169097', '水果', 'cheng zi qu pi', { 甜橙: 'tian cheng' }),
  food('西瓜瓤', 30, 'FDC-167765', '水果', 'xi gua rang', { 西瓜: 'xi gua' }),
  food('绿心猕猴桃', 61, 'FDC-168153', '水果', 'lv xin mi hou tao', { 奇异果: 'qi yi guo' }),
  food('草莓', 32, 'FDC-167762', '水果', 'cao mei'),
  food('蓝莓', 57, 'FDC-171711', '水果', 'lan mei'),
  food('核桃仁', 654, 'FDC-170187', '其他', 'he tao ren', { 核桃: 'he tao' }),
  food('烤花生仁（无盐）', 587, 'FDC-173806', '其他', 'kao hua sheng ren wu yan', { 花生米: 'hua sheng mi' }),
  food('橄榄油', 884, 'FDC-171413', '其他', 'gan lan you'),
  food('黑咖啡（现煮）', 1, 'FDC-171890', '其他', 'hei ka fei xian zhu', { 无糖黑咖啡: 'wu tang hei ka fei' })
]
