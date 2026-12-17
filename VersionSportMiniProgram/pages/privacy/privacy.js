const session = require('../../core/session.js')
const { options, hasConsent, setConsent, clearConsents } = require('../../utils/privacy.js')
const { requestLoginCode } = require('../../utils/wechat-auth.js')
const { closeAccount, revokeCoach } = require('../../services/privacy.js')
const { ROOT_ROUTES, openRootPage } = require('../../utils/root-nav.js')

function confirmAction(title, content, confirmText) {
  return new Promise(resolve => wx.showModal({
    title, content, confirmText, cancelText: '取消', confirmColor: '#ad391d',
    success: result => resolve(result.confirm === true),
    fail: () => resolve(false)
  }))
}

function toast(title) {
  wx.showToast({ title, icon: 'none' })
}

function choices() {
  return options.map(item => ({ ...item, enabled: hasConsent(item.key) }))
}

function isAdmin(user) {
  return user && (user.role === 'admin' || user.is_admin === true)
}

Page({
  data: {
    loggedIn: false, admin: false, wechat: false, busy: false,
    showPassword: false, choices: [], fromAuth: false, fromProfileEdit: false
  },

  onShow() {
    const user = session.getUser()
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    const route = previous && previous.route
    this.viewerToken = session.getToken()
    this.setData({
      fromAuth: route === 'pages/login/login' || route === 'pages/auth/auth',
      fromProfileEdit: route === 'pages/profile-edit/profile-edit',
      loggedIn: !!user, admin: !!isAdmin(user), wechat: !!user && user.login_type === 'wechat',
      showPassword: false, choices: choices()
    })
  },

  onHide() {
    this.viewerToken = null
    this.cancelClosure()
  },

  onUnload() {
    this.disposed = true
    this.viewerToken = null
    this.closureToken = null
  },

  isCurrent(token) {
    return this.viewerToken === token && session.isTokenCurrent(token)
  },

  changeChoice(event) {
    if (!this.isCurrent(this.viewerToken)) return this.onShow()
    const enabled = event.detail.value
    const ok = setConsent(event.currentTarget.dataset.key, enabled)
    this.setData({ choices: choices() })
    if (!ok) {
      wx.showModal({
        title: '设置未保存', showCancel: false,
        content: enabled ? '请检查本机存储后重试。' : '本次使用已关闭。请清理本机小程序数据，避免下次启动恢复旧设置。'
      })
    }
  },

  openDiary() {
    openRootPage(ROOT_ROUTES.energy)
  },

  returnToPrevious() {
    wx.navigateBack()
  },

  async stopSharing() {
    const token = this.viewerToken
    if (this.data.busy || !this.isCurrent(token)) return
    this.setData({ busy: true })
    try {
      const ok = await confirmAction('停止向教练共享？',
        '解除你作为学员的教练绑定，并撤回待处理的绑定申请。教练将无法继续查看共享信息，历史会话会保留。', '停止共享')
      if (!ok || !this.isCurrent(token)) return
      const result = await revokeCoach()
      if (!this.isCurrent(token)) return
      toast(result && result.success ? '已停止共享' : '操作未完成，请重试')
    } catch (error) {
      if (this.isCurrent(token)) toast(error.message || '暂时无法停止共享')
    } finally {
      if (!this.disposed) this.setData({ busy: false })
    }
  },

  cancelClosure() {
    this.closureToken = null
    if (this.data.showPassword) this.setData({ showPassword: false })
  },

  async beginClosure() {
    const token = this.viewerToken
    if (this.data.busy || !this.isCurrent(token) || isAdmin(session.getUser())) return
    const wechat = session.getUser().login_type === 'wechat'
    this.setData({ busy: true })
    try {
      const ok = await confirmAction('确定永久注销账号？',
        '账号、训练、饮食、计划、教练往来消息、金币和会员权益及该账号的上传文件都将永久删除，无法恢复。' +
        (wechat ? '确认后将验证当前微信身份并立即注销。' : '继续后需输入登录密码确认注销。'),
        wechat ? '永久注销' : '继续')
      if (!ok || !this.isCurrent(token)) return
      if (wechat) {
        const code = await requestLoginCode()
        await this.finishClosure(token, { code })
      } else {
        this.closureToken = token
        this.setData({ showPassword: true })
      }
    } catch (error) {
      if (this.isCurrent(token)) toast('微信身份验证失败，请重试')
    } finally {
      if (!this.disposed) this.setData({ busy: false })
    }
  },

  async submitPassword(event) {
    const token = this.closureToken
    if (this.data.busy || !this.isCurrent(token) || !this.data.showPassword) return
    const password = event.detail.value.password
    if (!password) return toast('请输入登录密码')
    // 密码只从提交事件读取，销毁表单后再发送，不写入页面数据或缓存。
    this.cancelClosure()
    this.setData({ busy: true })
    try {
      await this.finishClosure(token, { password })
    } finally {
      if (!this.disposed) this.setData({ busy: false })
    }
  },

  async finishClosure(token, credentials) {
    if (!this.isCurrent(token) || isAdmin(session.getUser())) return
    const userId = session.getUserId()
    let result
    try {
      result = await closeAccount(credentials)
      if (!result || result.success !== true) throw new Error('账号未注销，请重试')
    } catch (error) {
      if (this.isCurrent(token)) toast(error.message || '暂时无法注销，请重试')
      return
    }
    const settingsCleared = clearConsents(userId)
    if (!session.isTokenCurrent(token)) return
    const app = getApp()
    const sessionCleared = app.clearUserSession()
    app.clearLocalCache()
    this.viewerToken = null
    const notices = []
    if (result.media_cleanup_pending) notices.push('部分上传文件仍待服务器清理。')
    if (!settingsCleared || !sessionCleared) notices.push('请清理本机小程序数据，移除残留的登录信息或设置。')
    wx.reLaunch({
      url: ROOT_ROUTES.index,
      complete: () => {
        if (notices.length) wx.showModal({ title: '账号已注销', content: notices.join(''), showCancel: false })
        else toast('账号已注销')
      }
    })
  }
})
