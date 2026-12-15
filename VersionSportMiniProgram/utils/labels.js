function roleLabel(role) {
  if (role === 'vip') return 'VIP用户'
  if (role === 'coach') return '教练'
  if (role === 'admin') return '管理员'
  return '普通用户'
}

function loginTypeLabel(loginType) {
  return loginType === 'wechat' ? '微信登录' : '账号登录'
}

function applicationStatusLabel(status) {
  if (status === 'pending') return '教练申请待审核'
  if (status === 'approved') return '教练申请已通过'
  if (status === 'rejected') return '教练申请未通过'
  return ''
}

module.exports = {
  roleLabel,
  loginTypeLabel,
  applicationStatusLabel
}
