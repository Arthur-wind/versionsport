const test = require('node:test')
const assert = require('node:assert/strict')
const {
  formatMonthDayTime,
  escapeHtml,
  markdownToHtml,
  getDetailedScores,
  getScoreLevelClass,
  buildScoreItems
} = require('../utils/analysis-result.js')

test('formatMonthDayTime 兼容带时区的日期字符串', () => {
  assert.equal(formatMonthDayTime('2026-12-15 09:05:00'), '12-15-09-05')
  assert.equal(formatMonthDayTime('2026-12-15T09:05:00'), '12-15-09-05')
  assert.equal(formatMonthDayTime(''), '')
  assert.equal(formatMonthDayTime('not-a-date'), 'not-a-date')
})

test('markdownToHtml 会转义 HTML 并生成列表', () => {
  const html = markdownToHtml('**加粗** 与 <script>alert(1)</script>\n- 第一项\n- 第二项')

  assert.match(html, /<strong>加粗<\/strong>/)
  assert.ok(!html.includes('<script>'))
  assert.ok(html.includes('&lt;script&gt;'))
  assert.equal((html.match(/<ul>/g) || []).length, 1)
  assert.equal((html.match(/<li>/g) || []).length, 2)
  assert.match(html, /<\/ul>/)
  assert.equal(escapeHtml('"a" & \'b\''), '&quot;a&quot; &amp; &#39;b&#39;')
})

test('markdownToHtml 空内容使用转义后的占位文案', () => {
  assert.equal(markdownToHtml('', '暂无建议'), '<p>暂无建议</p>')
  assert.equal(markdownToHtml('', '<bad>'), '<p>&lt;bad&gt;</p>')
})

test('getDetailedScores 对视频帧取平均并忽略非数值', () => {
  assert.deepEqual(
    getDetailedScores({ detailed_scores: { angle: 90 } }, false),
    { angle: 90 }
  )
  assert.deepEqual(
    getDetailedScores({ summary: { detailed_scores_avg: { speed: 70 } } }, true),
    { speed: 70 }
  )

  const averaged = getDetailedScores({
    frames: [
      { detailed_scores: { angle: 80, speed: 10 } },
      { detailed_scores: { angle: 90, speed: 20, extra: 'x' } }
    ]
  }, true)

  assert.deepEqual(averaged, { angle: 85, speed: 15 })
})

test('评分等级按 90/75/60 分界', () => {
  assert.equal(getScoreLevelClass(90), 'score-excellent')
  assert.equal(getScoreLevelClass(89.9), 'score-good')
  assert.equal(getScoreLevelClass(75), 'score-good')
  assert.equal(getScoreLevelClass(74.9), 'score-fair')
  assert.equal(getScoreLevelClass(60), 'score-fair')
  assert.equal(getScoreLevelClass(59.9), 'score-poor')
})

test('buildScoreItems 按固定顺序输出分项并追加总分', () => {
  const items = buildScoreItems(
    { angle: 91.4, amplitude: 74.6, symmetry: 59.5, ignored: 100 },
    88.2,
    '总分'
  )

  assert.deepEqual(items.map((item) => item.name), ['角度得分', '幅度得分', '对称得分', '总分'])
  assert.deepEqual(items.map((item) => item.score), [91, 75, 60, 88])
  assert.deepEqual(
    items.map((item) => item.levelClass),
    ['score-excellent', 'score-good', 'score-fair', 'score-good']
  )
})
