# VersionSportMiniProgram 架构说明

本文描述微信小程序前端的目录分层、依赖方向、关键流程和扩展约定。后端接口与部署方式见仓库根目录的 [README](../../README.md)。

## 1. 设计目标

- **页面只处理页面自己的事**：数据加载、事件响应、`setData` 和页面级校验留在 `pages/`。
- **请求基础设施统一**：`wx.request` / `wx.uploadFile`、超时、错误分类、401 会话失效只由 `core/http.js` 处理。
- **登录态只有一个来源**：token 与当前用户由 `core/session.js` 持有和持久化，`app.js` 的 `globalData` 仅保留兼容镜像。
- **接口按业务域拆分**：每个 `services/*.js` 对应一组后端接口，页面不再面对一个包含全部接口的大对象。
- **共享代码有明确位置**：可复用逻辑放在 `core/`、`services/`、`utils/`，共享样式放在 `styles/`，页面目录不存放其他页面会依赖的代码。
- **可以自动验证**：页面登记、事件绑定、导航路径、模块导入和核心逻辑都有 Node 测试覆盖。

## 2. 分层与目录

```text
VersionSportMiniProgram/
├── app.js                     # 组合根与兼容入口
├── app.json / app.wxss
├── core/                      # 基础设施
│   ├── http.js                # 请求、上传、错误分类、401 回调
│   ├── session.js             # 会话状态与持久化
│   ├── tracking.js            # 使用埋点与 Page 包装
│   ├── ui.js                  # 错误提示与文案格式化
│   └── auth-guard.js          # 管理端身份校验
├── services/                  # 业务接口（只依赖 core/http.js）
│   ├── auth.js / user.js
│   ├── analysis.js / records.js / checkins.js
│   ├── training.js / coach.js / ai-coach.js
│   └── energy.js / vip.js / admin.js / usage.js
├── utils/                     # 工具、数据、展示模型与平台适配
├── styles/                    # 跨页面共享样式
├── components/                # 自定义组件
├── pages/                     # 页面
├── tests/                     # Node 测试与结构校验（不随小程序打包）
└── docs/                      # 架构文档（不随小程序打包）
```

依赖方向：

```text
app.js ──> core/tracking.js, core/http.js, core/session.js, services/*
pages/* ──> services/*, core/*, utils/*
services/* ──> core/http.js
core/http.js ──> core/session.js, utils/config.js
core/session.js ──> utils/config.js, utils/media.js
core/tracking.js ──> core/session.js, services/usage.js, utils/config.js
```

约束：

- `pages/` 之间不互相 `require` JS 或引用 WXSS；有复用价值的代码上移到 `utils/`、`core/` 或 `services/`。
- `services/` 不直接调用 `wx`，请求细节留在 `core/http.js`。
- `utils/` 不反向依赖页面；`websocket.js`、`wechat-auth.js` 属于平台适配器，可以调用 `core/` 与 `services/` 的公开能力。
- 页面通过 `app.startUserSession()`、`app.applyUserSession()` 和 `app.logout()` 更新会话，由应用同步 `globalData`。页面直接改写存储对象或镜像会使两者不一致。

## 3. 核心模块

### 3.1 `app.js`：组合根

`app.js` 只做三件事：

1. 在页面加载前调用 `tracking.installPageTracking()`，安装 `Page()` 包装。
2. 在 `onLaunch` 中清理解析结果临时存储、注册 401 失效处理、恢复会话。
3. 提供页面仍在使用的兼容入口：`isLoggedIn`、`applyUserSession`、`loadUserProfile`、`logout`、`resolveAvatarUrl`、`globalData` 等。

`globalData` 中仍保留页面依赖的字段：`userId`、`sessionToken`、`isLoggedIn`、`userInfo`、`avatarUrl`、`analysisResult`、`currentExercise`。其中 `analysisResult`、`pendingCoachApplication` 是页面间的导航数据传递，新增页面优先使用 URL 参数传递小数据。

### 3.2 `core/http.js`

职责：

- `request(url, options)`：调用 `wx.request`，自动附带 `Authorization: Bearer <token>`；`authenticated: false` 时不带 token。
- `uploadFile(url, filePath, fieldName)`：上传图片、视频和头像，解析上传响应。
- `buildQuery(params)`：过滤 `undefined`、`null`、空字符串后编码查询参数。
- `createNetworkError(err, url, channel)` 将微信 `errMsg` 归类为 `INVALID_DOMAIN`、`TLS_ERROR`、`NETWORK_TIMEOUT`、`NETWORK_UNREACHABLE`、`NETWORK_ERROR`。开发版区分本地调试提示和公网 `request`、`uploadFile` 合法域名提示。
- `createResponseError(statusCode, data, token, invalidateSession)`：提取 `message` / `error` / `detail`，生成带 `code`、`statusCode`、`response` 的 Error；当状态码为 401 且允许失效时调用已注册的失效处理器。
- `setUnauthorizedHandler(handler)`：由 `app.js` 在启动时注册，最终执行 `app.expireUserSession(token)`。

基础地址来自 `utils/config.js`。模拟器使用 `LOCAL_DEV_HOST`，真机开发版优先使用 `DEVICE_API_BASE`，留空时复用 `RELEASE_API_BASE`。体验版和正式版只读取 `RELEASE_API_BASE` 的 HTTPS 域名。没有可用地址时，`getConfiguredBaseUrl` 在发送请求前抛出 `SERVER_NOT_CONFIGURED`。详见[真机调试与服务器连接](device-network.md)。

错误处理约定：

| 场景 | 错误字段 | 页面处理方式 |
| --- | --- | --- |
| 业务失败 | `statusCode`、`code`、`response` | 读取 `error.message` 提示或按业务码分支 |
| 网络失败 | `code`、`rawErrMsg`、`requestUrl` | 提示检查网络 / 稍后重试 |
| 未配置地址、域名或证书问题 | `SERVER_NOT_CONFIGURED` / `INVALID_DOMAIN` / `TLS_ERROR` | 通过 `core/ui.js` 的 `showError` 弹窗提示 |
| 401 会话失效 | `statusCode: 401` | 由 `app.expireUserSession` 统一清理并回到登录页 |

### 3.3 `core/session.js`

`createSessionStore({ storage, apiBase, storageKey })` 可接入内存存储进行测试。默认实例使用微信同步存储接口，键为 `versionsportSession`，值为 `{ apiBase, token, user }`。

- `set(user, { token, persist })` 校验用户 ID 和令牌。登录、换号或更换令牌时先写入缓存，成功后才切换内存会话。写入失败会抛出中文错误并保留原状态。
- 同一用户更新资料时可沿用当前令牌，未提供头像字段时保留旧头像。若同一会话的资料写入缓存失败，内存和页面仍采用服务端确认的最新资料。
- `restore()` 校验服务地址、用户和令牌。无效缓存会尝试清除。读取异常时本次按未登录启动，保留原缓存供下次启动尝试恢复。
- `clear()` 先清空内存，再删除缓存。删除失败时尝试写入空字符串，两种操作都失败时返回 `false`。
- `getToken()`、`getUserId()`、`getUser()`、`isLoggedIn()`、`isTokenCurrent(token)` 供页面、请求层与 401 处理使用。

`app.js` 通过 `syncSessionState()` 把会话同步到 `globalData`。令牌改变时清除旧的 AI 对话、资料请求引用、分析结果和待审核教练申请。请求层只从 `core/session.js` 读取令牌。

### 3.4 `core/tracking.js`

- `installPageTracking()` 在 `app.js` 顶层执行，必须在页面模块求值前完成。
- 仅在已登录、`config.enableUsageTracking` 开启且当前账号在本机主动允许使用统计时上报。隐私页不上报，开发环境默认关闭。上报异步执行，失败时不阻断原方法。
- `onShow` 记录 `page_view`。自动交互埋点只接受带 `currentTarget` 的 `tap`、`longpress`、`confirm`、`submit`、`change` 和 `chooseavatar` 事件。相机帧、WebSocket 回调和普通内部调用不会记为点击。
- 同一事件对象转交给多个方法时只记录入口。默认按用户、事件类型、方法名和页面路径在 800 毫秒内去重。自动上报移除路由参数和片段，不复制 `detail` 或 `dataset`。
- 实时训练页将 `toggleAnalysis` 和 `saveTraining` 列入 `manualUsageActions`。准备发送首帧、结束已开始的训练、确认保存成功时分别记录 `training_start`、`training_end`、`training_saved`。这三项按每次训练的状态变化记录，不受 800 毫秒窗口限制。

### 3.5 `core/ui.js` 与 `core/auth-guard.js`

- `core/ui.js` 提供 `formatErrorMessage`、`showError`、`showToast`。未配置地址、域名和证书类错误使用弹窗，其余使用 Toast。
- `core/auth-guard.js`：`requireAdmin(deniedMessage)` 统一处理管理端页面的登录检查、管理员身份校验和失败后的导航；返回管理员用户或 `null`。

### 3.6 `services/`

服务函数只负责接口路径、方法、查询参数和请求体，统一从 `core/http.js` 取 `request`、`uploadFile`、`buildQuery`。

| 文件 | 负责的业务 | 典型接口 |
| --- | --- | --- |
| `auth.js` | 健康检查、微信 / 账号注册登录、退出 | `/auth/*`、`/health` |
| `user.js` | 资料查询、更新、头像上传 | `/user/*` |
| `privacy.js` | 记录查看与删除、停止教练共享、注销 | `/user/privacy/*` |
| `analysis.js` | 图片 / 视频动作分析上传 | `/analyze_image`、`/analyze_video` |
| `records.js` | 运动记录汇总与保存 | `/exercise_records/*`、`/save_exercise_record` |
| `checkins.js` | 今日签到、签到、日历 | `/checkins/*` |
| `training.js` | 训练计划、模板、收藏、教练下发、完成 | `/training-plans/*` |
| `measurements.js` | 按日查询、记录、修改、删除体重和围度 | `/body/measurements` |
| `slim.js` | VIP 七天排程与周报 | `/vip/slim-plan/*`、`/vip/weekly-report` |
| `coach.js` | 教练名片、绑定、会话、实时指导、申请、详情 | `/coach/*` |
| `ai-coach.js` | AI 教练对话 | `/ai/coach/chat` |
| `energy.js` | 每日热量与餐次记录 | `/energy/*` |
| `vip.js` | 会员概览与开通 | `/vip/*` |
| `admin.js` | 数据大盘、用户管理、教练申请审核 | `/admin/app/*` |
| `usage.js` | 使用埋点上报 | `/app/usage/track` |

新增接口时，先判断归属的业务域，在对应服务文件增加函数；页面只调用服务函数。若新增服务文件，需要在 `tests/services.test.js` 的导出清单中登记。

### 3.7 `utils/` 工具与平台适配

| 文件 | 内容 |
| --- | --- |
| `config.js` | 运行环境判定、API / WS 地址、超时与调试开关 |
| `media.js` | `resolveMediaUrl`、`resolveAvatarUrl` 解析媒体和头像地址，`withAvatarUrl` 为用户对象的副本添加展示用头像地址 |
| `exercises.js` | 7 类动作定义、动作指南、评分维度顺序 |
| `follow.js` | 展开训练组、控制计时和休息、生成进度展示数据 |
| `measurements.js` | 测量值校验、时间窗口与趋势图 |
| `slim.js` | 权益页面复核会员身份、账号隔离、周日期显示 |
| `energy.js` | 北京时间日期、餐次分组、时长格式化 |
| `foods.js` | 食物热量参考数据 |
| `analysis-result.js` | 分析结果的时间格式化、Markdown 转 HTML、分维度评分、等级映射 |
| `labels.js` | 身份、登录方式、申请状态统一文案 |
| `coach-materials.js` | 教练申请材料分组、附件地址解析 |
| `chat-layout.js` | 聊天页导航栏尺寸、消息时间、头像首字母、键盘 / 滚动行为 |
| `coach-status.js` | AI 教练额度状态文案 |
| `websocket.js` | 实时训练 WebSocket 封装 |
| `wechat-auth.js` | `wx.login`、微信登录可用性检查 |
| `root-nav.js` | 自定义底部导航的页面栈管理 |

### 3.8 `styles/`

`styles/chat.wxss` 存放教练对话与真人会话共用的聊天布局样式；`pages/coach/coach.wxss` 与 `pages/coach-chat/coach-chat.wxss` 通过 `@import` 引用，不再从页面目录中跨页面引用样式。

## 4. 关键流程

### 4.1 启动与会话恢复

1. `app.js` 模块求值：引入 `core/tracking.js` 并执行 `installPageTracking()`。
2. 注册 `App()` 配置。
3. `onLaunch`：清除 `analysisResultPayload` 临时项；注册 401 处理器；调用 `restoreSession()`。
4. `restoreSession()` 调用 `session.restore()`：校验 `apiBase`、解析用户、恢复 token。
5. `syncSessionState()` 将恢复结果写入 `globalData`。没有可用会话时，应用还会尝试删除旧版存储键。

### 4.2 登录、资料刷新、退出

- 登录页 / 认证页调用 `services/auth.js`，成功后用 `app.startUserSession(response)` 或 `app.applyUserSession(user, { token })` 写入会话。
- 页面刷新资料时调用 `app.loadUserProfile()`：同一 token 的并发请求会复用同一个 Promise；响应返回前如果用户资料已被更新、token 已变化，则丢弃旧响应，避免覆盖较新的资料。
- 资料编辑页先提交不含 `avatar_url` 的资料。选择新头像后，页面另行调用 `uploadUserAvatar()`。上传失败或响应缺少有效头像时，页面保留原头像和已保存的其他资料，并提示上传问题。
- `app.logout()` 用原令牌发起退出请求，随后立即清空本地会话。服务端返回成功或 401 时，方法返回 `true`。
- 普通请求或上传收到 401 时，`app.expireUserSession(token)` 仅清理与当前令牌匹配的会话，并跳转至 `/pages/login/login?reason=expired`。并发的旧 401 不会重复跳转或清除新会话。
- 退出或会话失效时，即使本地登录缓存既无法删除也无法覆盖，页面仍更新为未登录，并提示用户本机可能残留登录信息。

### 4.3 一次业务请求

```text
页面事件
  -> services/xxx.js 组装路径与参数
  -> core/http.js request() 读取会话 token
  -> wx.request
  -> 2xx 返回数据 / 非 2xx 生成 Error / 网络失败生成分类错误
  -> 页面 catch 后用 error.message 或业务码处理
```

上传请求走同层的 `wx.uploadFile`。分析上传与热量记录在页面层保留 `client_record_key`，用户重试时复用同一个 key。

### 4.4 运动分析

#### 照片与视频上传

1. `pages/exercise` 选择动作、图片或视频，校验文件类型与大小。
2. 调用 `services/analysis.js` 的 `analyzeImage` / `analyzeVideo`，带 `exercise_type` 与 `client_record_key`。
3. 成功后把结果放入 `app.globalData.analysisResult`，跳转 `pages/analysis`。照片仅评估画面中可见的静态姿势。视频采用后端 `summary` 的平均分、次数或有效支撑秒数和分项均分。保存时使用 `duration_seconds` 表示的有效训练时长，`video_duration_seconds` 单独表示视频全长。
4. 结果页用 `record_saved` 显示保存状态，`utils/analysis-result.js` 负责 HTML 转义、Markdown 转 rich-text、分项评分与等级样式。

#### 实时训练与成绩汇总

1. `pages/realtime` 记下启动训练时的用户 ID 和令牌。相机授权后通过 `utils/websocket.js` 连接分析服务。每帧携带 `capture_ms`，表示自开始采集以来的毫秒数。收到上一帧结果后才继续发帧，开合跳发送间隔至少 150 毫秒，其余动作至少 300 毫秒。
2. 视频和实时训练共用后端[动作汇总逻辑](../../VersionSport/motion_scoring.py)。动态动作从起点进入目标区再回位，按完整次数等权计分。平板支撑按有效支撑时长加权计分。`summary.final_count` 分别表示完整次数和有效整秒数。没有完整往返或有效支撑不足 1 秒时不生成可保存的汇总。
3. 动态动作显示已完成动作的均分，平板支撑训练中显示当前姿势分。手动结束时立即停止采集，已发出的最后一帧最多等待 1.2 秒。超时或末帧未识别到人体时仍保留此前的有效汇总。动态动作保存的时长取 `duration_seconds` 四舍五入后的整秒，最少 1 秒。平板支撑使用 `final_count` 中向下取整的有效秒数。
4. 实时连接若始终未收到 `summary` 字段，页面兼容旧服务的逐帧均分，只有计数或有效秒数达到 1 的帧才参与汇总。收到过该字段后，即使值为 `null`，也只采用有效的后端汇总。
5. 结束训练后，用户点「保存训练」调用 `saveExerciseRecord()`，失败重试沿用本次训练的 `client_record_key`。用户或令牌变化后停止推帧并丢弃旧会话的待保存成绩。
6. 已建立的连接若因令牌过期或被撤销而收到关闭码 `4401`，只清理该连接所属的当前会话。握手失败或收到通用关闭码 `1008` 时，通过用户资料接口复核登录。普通断线、空闲超时和服务暂不可用均保留登录。

### 4.5 教练与管理员共享展示

- `utils/labels.js` 统一身份、登录方式、申请状态文案，管理后台列表、用户详情、申请详情共用。
- `utils/coach-materials.js` 统一教练申请材料的标题、顺序、说明和附件 URL 解析，用户端教练详情与管理端审核共用。
- 教练名片、已绑定教练和教练详情通过 `withAvatarUrl()` 补全相对头像地址，保留完整 URL，缺少头像时使用默认图片。
- `utils/chat-layout.js` 被 AI 教练页和真人会话页共用；后续若继续增长，可拆为独立组件。

## 5. 页面开发约定

新增或修改页面时：

1. 四件套 `index.js` / `index.json` / `index.wxml` / `index.wxss` 必须齐全，并在 `app.json` 的 `pages` 中登记。结构测试会检查。
2. 事件绑定名必须在 `Page` 中存在同名方法；结构测试会扫描 WXML。
3. 页面通过 `services/*` 调接口，通过 `getToken` / `app.isLoggedIn()` 判断登录状态，不在页面里拼请求细节。
4. 需要登录的操作沿用现有体验：可访问页显示访客状态；需要拦截的操作弹窗或跳转登录页；管理端用 `requireAdmin()`。
5. 并发加载页面注意旧响应覆盖：用请求序号、`getToken()` 对比或页面可见性判断（参考 `index.js`、`exercise.js`、`coach-chat.js` 的现有做法）。
6. 页面跳转使用 `root-nav.js` 的 `openRootPage()` 处理底部导航，其他页面用 `wx.navigateTo`；导航字符串会由结构测试校验是否为已注册页面。
7. 新增共享代码按职责放入：
   - 请求 / 会话 / 埋点 / 通用 UI：`core/`
   - 后端接口：`services/`
   - 纯计算、数据表、展示模型、平台适配：`utils/`
   - 跨页面样式：`styles/`
   - 可复用视图：`components/`

## 6. 测试与校验

在 `VersionSportMiniProgram/` 目录执行（Node.js >= 18）：

```bash
npm test        # 全部单元测试与结构校验
npm run check   # 只运行结构校验
```

测试文件：

| 文件 | 覆盖 |
| --- | --- |
| `tests/session.test.js` | 会话恢复、存储读写和删除异常、换号、资料刷新、并发 401 与退出 |
| `tests/avatar.test.js` | 头像更换、上传失败保留原头像、教练名片与详情头像地址 |
| `tests/tracking.test.js` | 微信交互筛选、去重、上报字段、实时训练事件、迟到回调 |
| `tests/realtime-score.test.js` | 采集时间、发帧间隔、成绩汇总、旧协议、保存重试与会话变更 |
| `tests/http.test.js` | 查询参数、错误分类、token 注入、401 失效回调 |
| `tests/services.test.js` | 各业务域导出清单、接口 URL / 方法 / 请求体 / 上传字段 |
| `tests/energy.test.js` | 北京时间日期、餐次分组、时长格式 |
| `tests/analysis-result.test.js` | HTML 转义、Markdown 列表、视频分项均分及旧格式兼容、评分等级 |
| `tests/shared-helpers.test.js` | 身份文案、申请材料、AI 额度文案、聊天时间与头像 |
| `tests/structure.test.js` | JS/JSON 语法、页面与组件登记、导航路径、WXSS 引用、WXML 事件绑定、`require` 与解构导入、`app.js` 组合根与会话恢复 |

测试与文档通过 `project.config.json` 的 `packOptions.ignore` 排除，不进入小程序包。

## 7. 已知技术债与后续建议

1. **`pages/analysis` 仍承担两种模式**：分析结果与教练工作台共用同一个页面。建议后续将 `coach` 模式拆成独立页面（例如 `pages/coach-center/`），让结果页只负责结果展示与跳转。本次已移除其无 WXML 引用的旧聊天逻辑。
2. **大页面仍可继续拆分**：`coach-chat`、`training-plan-editor`、`history` 等页面超过 400 行，可继续把展示模型和纯函数上移到 `utils/`，把可复用视图做成组件。
3. **请求中的 `user_id` 与登录态重复**：当前保留 `user_id` / `coach_id` 等参数以兼容后端；理想方案是后端完全从会话识别用户，前端服务层再移除这些参数。
4. **页面间数据传递**：`analysisResult`、`pendingCoachApplication` 通过 `globalData` 暂存，页面被重新加载时可能丢失。建议后续改为 URL 参数或后端按 id 拉取详情。
5. **部分历史文件仍使用 `\uXXXX` 转义中文**：`profile.js`、`profile-edit.js`、`training-plan-editor.js`、部分页面 JSON 等仍保留历史转义；按 README 编码规范，后续改动这些文件时应改为直接中文字符。
6. **没有请求自动重试和取消**：页面用 `client_record_key` 支持用户手动重试；若需要自动重试 / 取消，应在 `core/http.js` 设计统一的幂等键与 Abort 机制，避免对非幂等 POST 重试。
7. **`admin-coach-detail` 依赖 `globalData.pendingCoachApplication`**：从申请列表进入后如果页面被重载，暂存数据会丢失；建议后端提供按申请 id 查询详情的接口。
8. **错误提示尚未全量统一**：`core/ui.js` 已提供统一入口，但部分页面仍直接调用 `wx.showToast` / `wx.showModal`，后续可逐步迁移。
9. **尚无 CI**：当前校验通过本地 `npm test` 执行，接入代码托管后可把两条命令加入流水线。

## 8. 新增功能检查清单

- [ ] 新接口已在对应 `services/*.js` 中添加，必要时更新服务导出测试。
- [ ] 页面只通过服务函数、`core/session.js` 与 `utils/*` 获取数据。
- [ ] 新增页面四件套齐全并已在 `app.json` 注册。
- [ ] 事件绑定名与 `Page` 方法一致。
- [ ] 涉及登录 / 角色 / 并发加载时按现有约定处理。
- [ ] 运行 `npm test` 通过。
- [ ] 如改动分包、样式或资源路径，在微信开发者工具中做一次构建与真机验证。
