// 每 100 克可食部分的参考热量（千卡）。饮品按克计，调味和额外用油需另计。
// 广州市卫健委 https://kepu.wjw.gz.gov.cn/home/jktt/content/mpost_4568.html
// 北京市卫健委 https://wjw.beijing.gov.cn/bmfw_20143/jkzs/jksh/202411/t20241121_3947159.html
// 《中国食物成分表》第 6 版 https://www.samr.gov.cn/ltb/ysbj/art/2019/art_19b6c04cf3574306b216a25221a540f0.html
// WS/T 557—2017 表 E.1 https://www.nhc.gov.cn/ewebeditor/uploadfile/2017/08/20170811094212876.pdf#page=12
// USDA FoodData Central 的 FDC 编号对应 SR Legacy 中的 fdc_id，能量取 nutrient_id 1008。
// https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_csv_2018-04.zip
module.exports = [
  { name: '米饭', kcalPer100g: 116, source: '广州市卫健委' },
  { name: '馒头', kcalPer100g: 223, source: '广州市卫健委' },
  { name: '米粥', kcalPer100g: 46, source: '北京市卫健委' },
  { name: '燕麦片（干）', kcalPer100g: 379, source: 'FDC-173904' },
  { name: '烤红薯（去皮）', kcalPer100g: 90, source: 'FDC-168483' },
  { name: '水煮蛋（去壳）', kcalPer100g: 155, source: 'FDC-173424' },
  { name: '烤鸡胸肉（去皮）', kcalPer100g: 165, source: 'FDC-171477' },
  { name: '南豆腐', kcalPer100g: 57, source: 'WS/T 557—2017' },
  { name: '牛奶', kcalPer100g: 54, source: '中国食物成分表第6版' },
  { name: '豆浆', kcalPer100g: 31, source: '中国食物成分表第6版' },
  { name: '全脂原味酸奶', kcalPer100g: 61, source: 'FDC-171284' },
  { name: '黄瓜（生）', kcalPer100g: 15, source: 'WS/T 557—2017' },
  { name: '西红柿（生）', kcalPer100g: 19, source: 'WS/T 557—2017' },
  { name: '苹果（带皮）', kcalPer100g: 52, source: 'FDC-171688' },
  { name: '香蕉（去皮）', kcalPer100g: 89, source: 'FDC-173944' }
]
