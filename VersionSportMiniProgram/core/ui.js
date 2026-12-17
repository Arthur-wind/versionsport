function formatErrorMessage(error, fallbackMessage) {
  if (error && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim()
  }
  return fallbackMessage || '操作失败'
}

function showError(error, fallbackMessage) {
  const message = formatErrorMessage(error, fallbackMessage)
  const modalCodes = new Set(['INVALID_DOMAIN', 'TLS_ERROR', 'SERVER_NOT_CONFIGURED'])

  if (error && modalCodes.has(error.code)) {
    wx.showModal({
      title: '提示',
      content: message,
      showCancel: false
    })
    return
  }

  wx.showToast({ title: message, icon: 'none' })
}

function showToast(title) {
  wx.showToast({ title: String(title || ''), icon: 'none' })
}

module.exports = {
  formatErrorMessage,
  showError,
  showToast
}
