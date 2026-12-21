# 食物库的热量和营养素来源

[食物库](../utils/foods.js)按每 100 克可食部分记录热量（千卡）、蛋白质、碳水化合物和脂肪（克）。饮品也按克称量。生熟、去皮和烹调状态以标准名称为准。别名只用于检索。每份估算值为每百克含量乘以实际克数再除以 100。调味和用油应另计。

食物库的 40 种食物均有三项营养素参考值。原表的 0 保留为数值。旧记录和手填记录中未知的营养素用 `null` 表示，不用热量倒推。不同数据表对碳水化合物和膳食纤维的处理可能有差异，热量沿用原有来源。

## USDA FoodData Central

32 种带 `FDC-` 编号的食物取自 [SR Legacy 2018 年 4 月版](https://fdc.nal.usda.gov/download-datasets/)，使用 [CSV 压缩包](https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_csv_2018-04.zip)。本次核对的文件 SHA-256 为 `b80817294b8850530aaedf2e515c02593b1824f763a0ff356e5c2081643e6fd0`。

1. 取 `source` 中的数字作为 `fdc_id`，用 `food.csv` 的 `description` 核对食材和加工状态。
2. 在 `food_nutrient.csv` 按 `fdc_id` 与 `nutrient_id` 读取 `amount`。字段含义及单位来自 `nutrient.csv`。

| 字段 | nutrient_id | 含义 | 单位 |
| --- | --- | --- | --- |
| `kcalPer100g` | 1008 | 能量 | 千卡 |
| `proteinPer100g` | 1003 | 蛋白质 | 克 |
| `carbsPer100g` | 1005 | 碳水化合物，差减法 | 克 |
| `fatPer100g` | 1004 | 总脂肪 | 克 |

## 国内食物

`source` 保留原热量出处。`nutrientSource` 单列营养素出处。三种主食的原文只给热量，另按同等重量且热量相符的食物查证营养成分。

| 食物 | 热量出处 | 营养素出处与定位 |
| --- | --- | --- |
| 米饭 | [广州市卫健委，主食热量比较](https://kepu.wjw.gz.gov.cn/home/jktt/content/mpost_4568.html) | [黑龙江健康网转引《中国食物成分表》第 6 版](https://ljjk.org.cn/articleNews.do?id=4481)，每 100 克食物成分表的米饭列。另核对[蒸米饭均值](https://nlc.chinanutri.cn/fq/foodinfo/287.html)。 |
| 馒头 | [广州市卫健委，主食热量比较](https://kepu.wjw.gz.gov.cn/home/jktt/content/mpost_4568.html) | [中国医药信息查询平台，馒头营养成分](https://m.dayi.org.cn/food_nutrition/475)，与[馒头均值](https://nlc.chinanutri.cn/fq/foodinfo/272.html)相符。 |
| 米粥 | [北京市卫健委，首都儿科研究所](https://wjw.beijing.gov.cn/bmfw_20143/jkzs/jksh/202411/t20241121_3947159.html) | 以粳米粥为参考，按《中国食物成分表》第 6 版[转录表的 012404 行](https://foodsect.com/d/1932-zhong-guo-shi-wu-cheng-fen-biao-biao-zhun-ban-di-6-ban-neng-liang-he-shi-wu-yi-ban-ying-yang-cheng-fen?page=2)和[粳米粥营养成分](https://nlc.chinanutri.cn/fq/foodinfo/288.html)交叉核对。稀稠程度会影响每百克含量。 |
| 牛奶、豆浆 | [国家市场监管总局，牛奶、豆浆哪个更适合你？](https://www.samr.gov.cn/ltb/ysbj/art/2019/art_19b6c04cf3574306b216a25221a540f0.html) | 同文每 100 克营养素对照表，转引《中国食物成分表》第 6 版。 |
| 南豆腐 | [WS/T 557—2017 表 E.1](https://www.nhc.gov.cn/ewebeditor/uploadfile/2017/08/20170811094212876.pdf#page=13) | [商洛学院《食品卫生与检验》课程案例库](https://jwc.slxy.edu.cn/__local/8/D5/29/6E1763AB8D61F50B6A23C0D81AD_7F11B800_5A7BEC.pdf#page=80)，PDF 第 80 页、印刷页 74 的每 100 克南北豆腐对照表。 |
| 黄瓜（生）、西红柿（生） | [WS/T 557—2017 表 E.1](https://www.nhc.gov.cn/ewebeditor/uploadfile/2017/08/20170811094212876.pdf#page=13) | [南京航空航天大学校医院《膳食营养指南》附表二](https://hospital.nuaa.edu.cn/2010/1111/c2386a55399/page.htm)，黄瓜（胡瓜）、番茄（西红柿）两行。原表未注明烹调状态，根据食部和水分按鲜品处理。热量与蛋白质均与前列标准每百克数据一致，碳水沿用该附表数值。[不同版本的碳水口径说明](https://sfncc.caas.cn/yyjk/37154.htm)。 |

国内食物通过上述公开页面核对，未直接查阅纸质版。中国疾控中心营养与健康所的查询平台注明，未经允许不得将平台数据用于商业目的。商业使用前应核实相应数据的授权范围。

在小程序目录运行 `node --test tests/food-search.test.js tests/food-nutrients.test.js` 可离线检查检索及营养素字段、原始精度与缺失值。
