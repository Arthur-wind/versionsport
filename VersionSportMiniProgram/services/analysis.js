const { uploadFile, buildQuery } = require('../core/http.js')
const { hasConsent } = require('../utils/privacy.js')

function analysisQuery(exerciseType, recordKey) {
  return buildQuery({
    exercise_type: exerciseType,
    client_record_key: recordKey,
    ...(hasConsent('cloud') ? { allow_cloud: true } : {})
  })
}

function analyzeImage(imagePath, exerciseType = 'squat', recordKey) {
  const query = analysisQuery(exerciseType, recordKey)
  return uploadFile(`/analyze_image${query}`, imagePath, 'image')
}

function analyzeVideo(videoPath, exerciseType = 'squat', recordKey) {
  const query = analysisQuery(exerciseType, recordKey)
  return uploadFile(`/analyze_video${query}`, videoPath, 'video')
}

module.exports = {
  analyzeImage,
  analyzeVideo
}
