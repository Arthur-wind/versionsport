const fs = require('fs')
const path = require('path')
const vm = require('vm')
const test = require('node:test')
const assert = require('node:assert/strict')

const { installWxStub } = require('./helpers/wx-env.js')
const env = installWxStub()
const { installMiniProgramRuntime } = require('./helpers/miniprogram-runtime.js')
installMiniProgramRuntime()

const ROOT = path.resolve(__dirname, '..')

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, files)
    else files.push(full)
  }
  return files
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join('/')
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'))
}

const appConfig = readJson('app.json')
const pageRoutes = new Set(appConfig.pages.map((page) => '/' + page))
const sourceFiles = walk(ROOT).filter((file) => !rel(file).startsWith('tests/'))

const WXML_HANDLER_PATTERN = /(?:capture-bind|capture-catch|mut-bind|bind|catch)[a-zA-Z:.-]*\s*=\s*"([^"]*)"/g
const ROUTE_PATTERN = /\/pages\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/g

function collectHandlers(wxml) {
  const withoutComments = wxml.replace(/<!--[\s\S]*?-->/g, '')
  const handlers = new Set()
  for (const match of withoutComments.matchAll(WXML_HANDLER_PATTERN)) {
    const value = match[1].trim()
    if (!value || value.includes('{{')) continue
    handlers.add(value)
  }
  return [...handlers]
}

function resolveComponentPath(baseDir, componentPath) {
  if (componentPath.startsWith('/')) return path.join(ROOT, componentPath.slice(1))
  return path.resolve(baseDir, componentPath)
}

function assertComponentFiles(baseDir, componentPath, context) {
  const base = resolveComponentPath(baseDir, componentPath)
  for (const ext of ['.js', '.json', '.wxml', '.wxss']) {
    assert.ok(fs.existsSync(base + ext), `${context} 引用的组件缺少 ${componentPath}${ext}`)
  }
}

test('JS 语法与 JSON 配置均有效', () => {
  for (const file of sourceFiles) {
    if (file.endsWith('.js')) {
      const source = fs.readFileSync(file, 'utf8')
      assert.doesNotThrow(() => new vm.Script(source, { filename: rel(file) }), rel(file))
    } else if (file.endsWith('.json')) {
      assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, 'utf8')), rel(file))
    }
  }
})

test('页面和组件文件完整登记', () => {
  assert.equal(pageRoutes.size, appConfig.pages.length, 'app.json pages 不应重复')

  for (const page of appConfig.pages) {
    for (const ext of ['.js', '.json', '.wxml', '.wxss']) {
      assert.ok(fs.existsSync(path.join(ROOT, page + ext)), `页面 ${page} 缺少 ${ext}`)
    }
    const pageJson = readJson(page + '.json')
    for (const [name, componentPath] of Object.entries(pageJson.usingComponents || {})) {
      assertComponentFiles(path.dirname(path.join(ROOT, page)), componentPath, `${page}.json (${name})`)
    }
  }

  const pageWxmlFiles = sourceFiles.filter((file) => file.endsWith('.wxml') && rel(file).startsWith('pages/'))
  for (const file of pageWxmlFiles) {
    const route = '/' + rel(file).replace(/\.wxml$/, '')
    assert.ok(pageRoutes.has(route), `页面 ${route} 未在 app.json 注册`)
  }

  const componentJsonFiles = sourceFiles.filter((file) => file.endsWith('.json') && rel(file).startsWith('components/'))
  for (const file of componentJsonFiles) {
    const componentConfig = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!componentConfig.component) continue
    const base = file.replace(/\.json$/, '')
    for (const ext of ['.js', '.wxml', '.wxss']) {
      assert.ok(fs.existsSync(base + ext), `组件 ${rel(base)} 缺少 ${ext}`)
    }
  }
})

test('导航路径均指向已注册页面', () => {
  for (const file of sourceFiles) {
    if (!/\.(js|wxml|json)$/.test(file)) continue
    if (file.endsWith('project.config.json') || file.endsWith('project.private.config.json')) continue
    const source = fs.readFileSync(file, 'utf8')
    for (const match of source.matchAll(ROUTE_PATTERN)) {
      assert.ok(pageRoutes.has(match[0]), `${rel(file)} 导航到未注册页面 ${match[0]}`)
    }
  }
})

test('页面导航和窗口底色与首页一致', () => {
  const home = { ...appConfig.window, ...readJson(appConfig.pages[0] + '.json') }
  for (const page of appConfig.pages) {
    const config = { ...appConfig.window, ...readJson(page + '.json') }
    for (const key of ['navigationBarBackgroundColor', 'navigationBarTextStyle', 'backgroundColor']) {
      assert.equal(config[key].toLowerCase(), home[key].toLowerCase(), page + ' ' + key)
    }
  }
})

test('页面和共享样式引用的主题变量均在 app.wxss 中定义', () => {
  const appStyle = fs.readFileSync(path.join(ROOT, 'app.wxss'), 'utf8')
  const names = new Set([...appStyle.matchAll(/(--vs-[\w-]+)\s*:/g)].map(match => match[1]))
  for (const file of sourceFiles.filter(item => item.endsWith('.wxss'))) {
    const css = fs.readFileSync(file, 'utf8')
    for (const [, name] of css.matchAll(/var\(\s*(--vs-[\w-]+)/g)) {
      assert.ok(names.has(name), rel(file) + ' 引用了未定义的主题变量 ' + name)
    }
  }
})

test('WXML 引用的模板和本地界面图片存在', () => {
  for (const file of sourceFiles.filter(item => item.endsWith('.wxml'))) {
    const source = fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    for (const [, src] of source.matchAll(/<(?:import|include)\s+src=["']([^"']+)["']/g)) {
      assert.ok(fs.existsSync(resolveComponentPath(path.dirname(file), src)), rel(file) + ' 缺少模板 ' + src)
    }
    for (const [src] of source.matchAll(/\/images\/ui\/[\w.-]+\.(?:svg|png|jpg)\b/g)) {
      assert.ok(fs.existsSync(path.join(ROOT, src)), rel(file) + ' 缺少图片 ' + src)
    }
  }
})

test('WXSS @import 路径有效', () => {
  for (const file of sourceFiles.filter((item) => item.endsWith('.wxss'))) {
    const source = fs.readFileSync(file, 'utf8')
    for (const match of source.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g)) {
      const target = path.resolve(path.dirname(file), match[1])
      assert.ok(fs.existsSync(target), `${rel(file)} 引用不存在的样式 ${match[1]}`)
    }
  }
})

test('WXML 事件绑定均有对应的 JS 实现', () => {
  for (const page of appConfig.pages) {
    const jsFile = path.join(ROOT, page + '.js')
    const wxmlFile = path.join(ROOT, page + '.wxml')
    let definition = null
    global.Page = (def) => {
      definition = def
      return def
    }
    delete require.cache[require.resolve(jsFile)]
    require(jsFile)
    assert.ok(definition, `${page}.js 没有注册 Page`)

    for (const handler of collectHandlers(fs.readFileSync(wxmlFile, 'utf8'))) {
      assert.equal(typeof definition[handler], 'function', `${page}.wxml 绑定的 ${handler} 未实现`)
    }
  }

  const componentBase = 'components/root-nav/root-nav'
  const jsFile = path.join(ROOT, componentBase + '.js')
  let definition = null
  global.Component = (def) => {
    definition = def
    return def
  }
  delete require.cache[require.resolve(jsFile)]
  require(jsFile)
  const methods = (definition && definition.methods) || {}
  for (const handler of collectHandlers(fs.readFileSync(path.join(ROOT, componentBase + '.wxml'), 'utf8'))) {
    assert.equal(typeof methods[handler], 'function', `${componentBase}.wxml 绑定的 ${handler} 未实现`)
  }
})

test('模块引用与解构导入均有效', () => {
  const jsFiles = sourceFiles.filter((file) => file.endsWith('.js'))

  for (const file of jsFiles) {
    const source = fs.readFileSync(file, 'utf8')
    const dir = path.dirname(file)

    for (const match of source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const spec = match[1]
      assert.ok(spec.startsWith('.'), `${rel(file)} 使用了非相对模块引用 ${spec}`)
      assert.doesNotThrow(() => require.resolve(path.resolve(dir, spec)), `${rel(file)} 引用不存在 ${spec}`)
    }

    for (const match of source.matchAll(/const\s*\{([\s\S]*?)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const spec = match[2]
      const target = require.resolve(path.resolve(dir, spec))
      const moduleExports = require(target)
      for (const part of match[1].split(',')) {
        const trimmed = part.trim()
        if (!trimmed || trimmed.startsWith('...')) continue
        const key = trimmed.split(':')[0].trim()
        assert.ok(
          Object.prototype.hasOwnProperty.call(moduleExports, key),
          `${rel(file)} 从 ${spec} 导入的 ${key} 不存在`
        )
      }
    }
  }
})

test('app.js 组合根可加载并保留页面依赖的入口', () => {
  let appDefinition = null
  global.Page = (def) => def
  global.App = (def) => {
    appDefinition = def
    return def
  }
  const file = path.join(ROOT, 'app.js')
  delete require.cache[require.resolve(file)]
  require(file)

  assert.ok(appDefinition, 'app.js 未调用 App()')
  for (const method of [
    'onLaunch',
    'restoreSession',
    'syncSessionState',
    'isLoggedIn',
    'startUserSession',
    'resolveAvatarUrl',
    'applyUserSession',
    'clearUserSession',
    'clearLocalCache',
    'logout',
    'expireUserSession',
    'loadUserProfile',
    'trackUsage',
    'trackPageView'
  ]) {
    assert.equal(typeof appDefinition[method], 'function', `app.js 缺少 ${method}`)
  }
  assert.equal(appDefinition.globalData.defaultAvatar, '/images/icons/default.png')

  const app = Object.assign({}, appDefinition, {
    globalData: { ...appDefinition.globalData }
  })
  env.storage.set('versionsportSession', {
    apiBase: 'http://127.0.0.1:8001',
    token: 'token-restore',
    user: { id: 11, username: '恢复用户', avatar_url: '/uploads/a.png' }
  })
  app.onLaunch()
  assert.equal(app.globalData.userId, 11)
  assert.equal(app.globalData.sessionToken, 'token-restore')
  assert.equal(app.globalData.isLoggedIn, true)
  assert.equal(app.globalData.userInfo.username, '恢复用户')
  assert.equal(app.globalData.avatarUrl, 'http://127.0.0.1:8001/uploads/a.png')
  assert.equal(app.isLoggedIn(), true)

  const updated = app.applyUserSession({ id: 11, username: '新昵称' }, { token: 'token-new' })
  assert.equal(updated.username, '新昵称')
  assert.equal(app.globalData.sessionToken, 'token-new')
  assert.equal(env.storage.get('versionsportSession').token, 'token-new')

  app.clearUserSession()
  assert.equal(app.isLoggedIn(), false)
  assert.equal(app.globalData.userId, 0)
  assert.equal(env.storage.get('versionsportSession'), '')
})
