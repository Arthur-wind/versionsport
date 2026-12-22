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
      { detailed_scores: { angle: 90, speed: '20', extra: 'x' } },
      { detailed_scores: { angle: null, speed: '', symmetry: false, amplitude: 101 } }
    ]
  }, true)

  assert.deepEqual(averaged, { angle: 85, speed: 15 })
  assert.deepEqual(buildScoreItems({ speed: ' ', angle: 0, leg_width: true }, 75).map(item => item.score), [0, 75])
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
    { angle: 91.4, amplitude: 74.6, symmetry: 59.5, alignment: null, speed: 'bad', ignored: 100 },
    88.2,
    '总分'
  )

  assert.deepEqual(items.map((item) => item.name), ['角度得分', '幅度得分', '对称得分', '总分'])
  assert.deepEqual(items.map((item) => item.score), [91.4, 74.6, 59.5, 88.2])
  assert.deepEqual(
    items.map((item) => item.levelClass),
    ['score-excellent', 'score-fair', 'score-poor', 'score-good']
  )
})

test('上传结果与实时成绩保留相同精度，平板显示有效整秒，照片不显示次数', () => {
  require('./helpers/wx-env.js').installWxStub()
  const { captured } = require('./helpers/miniprogram-runtime.js').installMiniProgramRuntime()
  require('../pages/analysis/analysis.js')
  const page = { ...captured.pages[0], setData(patch) { Object.assign(this.data, patch) } }
  const summary = { score_basis: 'hold', avg_score: 89.94, final_count: 7, detailed_scores_avg: { angle: 82.31 } }
  page.normalizePayload({ exerciseType: 'plank', uploadType: 'video', result: { summary } })
  assert.equal(page.data.scoreLabel, '有效支撑均分')
  assert.equal(page.data.countValue, '7 秒')
  assert.equal(page.data.mainScore, 89.94)
  assert.deepEqual(page.data.scoreItems.map(item => item.score), [82.31, 89.94])
  assert.equal(page.data.scoreItems[1].levelClass, 'score-good')
  assert.equal(page.data.formReview, '')
  const review = { model: 'form-v1', label: 'bad' }
  const video = { exerciseType: 'squat', uploadType: 'video', result: {
    success: true, summary: { avg_score: 78, final_count: 3, form_review: review, most_common_feedback: '保持节奏' }
  } }
  page.normalizePayload(video)
  assert.equal(page.data.formReview, '建议对照示范复核动作')
  assert.equal(page.data.mainScore, 78)
  assert.equal(page.data.countValue, 3)
  assert.equal(page.data.feedbackHtml, '<p>保持节奏</p>')
  page.normalizePayload({ ...video, result: { ...video.result, success: false } })
  assert.equal(page.data.formReview, '')
  page.normalizePayload({ ...video, result: { success: true, summary, form_review: review } })
  assert.equal(page.data.formReview, '')
  page.normalizePayload(video)
  page.normalizePayload({ exerciseType: 'squat', uploadType: 'image', result: { score: 87.65 } })
  assert.equal(page.data.formReview, '')
  assert.equal(page.data.showCount, false)
  assert.equal(page.data.scoreLabel, '单帧姿势得分')
  assert.equal(page.data.mainScore, 87.65)
})

test('视频需复核或不可判时不显示正常高分，给出重录指引', () => {
  require('./helpers/wx-env.js').installWxStub()
  const { captured } = require('./helpers/miniprogram-runtime.js').installMiniProgramRuntime()
  delete require.cache[require.resolve('../pages/analysis/analysis.js')]
  require('../pages/analysis/analysis.js')
  const page = { ...captured.pages[0], setData(patch) { Object.assign(this.data, patch) } }
  for (const status of ['review', 'unavailable']) {
    page.normalizePayload({ exerciseType: 'squat', uploadType: 'video', result: {
      success: true, summary: { avg_score: 99, final_count: 3 }, ai_feedback: '高分',
      result_quality: { status, reasons: ['frequent_loss'], observations: { effective_fps: 2 } }
    } })
    assert.equal(page.data.mainScore, '—')
    assert.deepEqual(page.data.scoreItems, [])
    assert.match(page.data.feedbackHtml, /丢失.*重录/)
    assert.doesNotMatch(page.data.feedbackHtml, /高分/)
    assert.match(page.data.qualityDetails, /有效 2 帧/)
    assert.equal(page.data.showCount, status === 'review')
    assert.equal(page.data.recordSaved, false)
  }
})
