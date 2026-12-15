const { uploadFile, buildQuery } = require('../core/http.js')

function analyzeImage(imagePath, exerciseType = 'squat', recordKey) {
  const query = buildQuery({ exercise_type: exerciseType, client_record_key: recordKey })
  return uploadFile(`/analyze_image${query}`, imagePath, 'image')
}

function analyzeVideo(videoPath, exerciseType = 'squat', recordKey) {
  const query = buildQuery({ exercise_type: exerciseType, client_record_key: recordKey })
  return uploadFile(`/analyze_video${query}`, videoPath, 'video')
}

module.exports = {
  analyzeImage,
  analyzeVideo
}
