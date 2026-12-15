const { resolveMediaUrl } = require('./media.js')

const MATERIAL_SECTIONS = [
  { key: 'national_certificates', title: '国家职业资格证书', noteKey: '', urlsKey: 'national_certificates' },
  { key: 'cbba_certificates', title: 'CBBA 证书', noteKey: 'cbba_note', urlsKey: 'cbba_certificates' },
  { key: 'emergency_certificates', title: '急救证书', noteKey: '', urlsKey: 'emergency_certificates' },
  { key: 'physique_photos', title: '训练痕迹形体照', noteKey: '', urlsKey: 'physique_photos' },
  { key: 'competition_results', title: '竞赛成绩', noteKey: 'competition_note', urlsKey: 'competition_results' },
  { key: 'international_certificates', title: '国际认证证书', noteKey: 'international_note', urlsKey: 'international_certificates' },
  { key: 'health_reports', title: '健康证明', noteKey: '', urlsKey: 'health_reports' },
  { key: 'no_crime_records', title: '无犯罪记录证明', noteKey: '', urlsKey: 'no_crime_records' },
  { key: 'success_case_images', title: '成功案例', noteKey: 'success_cases_note', urlsKey: 'success_case_images' }
]

// 入参可以是申请对象（含 materials）或 materials 本身。
function buildMaterialSections(source) {
  const materials = (source && source.materials) || source || {}
  return MATERIAL_SECTIONS
    .map((section) => ({
      key: section.key,
      title: section.title,
      note: section.noteKey ? (materials[section.noteKey] || '') : '',
      urls: (materials[section.urlsKey] || []).map((url) => resolveMediaUrl(url))
    }))
    .filter((section) => section.urls.length || section.note)
}

module.exports = {
  buildMaterialSections
}
