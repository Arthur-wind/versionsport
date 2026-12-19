# VersionSportMiniProgram · 微信小程序前端

AI 运动识别与纠正平台的用户端，配合 `../VersionSport` 的 FastAPI 后端使用。

第二阶段的权限、计时流程和升级顺序见[连续跟练与会员功能](docs/phase-two.md)。相机授权、动作识别、评分和真机验收见[AI 连续跟练](docs/ai-follow.md)。

## 页面（29 个）

### 用户端

| 页面 | 路径 | 说明 |
| --- | --- | --- |
| 首页 | `pages/index` | 今日计划与训练、签到、AI 教练、运动统计和饮食记录 |
| 饮食日记 | `pages/energy/energy` | 按日期查看饮食摄入和运动消耗 |
| 隐私与数据 | `pages/privacy` | 授权、资料管理、停止教练共享和注销 |
| 运动记录管理 | `pages/record-manage` | 按日期查看和删除训练场次与照片快评 |
| 记录饮食 | `pages/energy/meal` | 食物搜索、常吃食物、整餐复用、批量保存及单项编辑和删除 |
| 运动 | `pages/exercise` | 动作选择，进入拍摄 / 上传分析 |
| 实时纠正 | `pages/realtime` | 相机采集、WebSocket 实时反馈、结束后手动保存训练 |
| 分析结果 | `pages/analysis` | 照片与视频评分明细、改进建议、记录保存状态 |
| 运动记录 | `pages/history` | 历史记录与维度统计 |
| 训练计划 | `pages/training-plan` | 我的计划、模板库 |
| 连续跟练 | `pages/follow` | AI 捕捉或仅计时，自动换组、暂停恢复、成绩核对与打卡 |
| 体重与围度 | `pages/measurements` | 体重、腰围、臀围的测量明细与趋势 |
| 个性化减脂计划 | `pages/slim-plan` | VIP 七天排程，预览后添加 |
| 每周减脂报告 | `pages/weekly-report` | VIP 按周回顾运动、计划、记餐和测量变化 |
| 创建训练 | `pages/training-plan-editor` | 自定义训练计划 |
| AI 教练 | `pages/coach` | 快捷提问、参考要点、发送失败重试 |
| 教练详情 | `pages/coach-detail` | 教练资料与绑定入口 |
| 教练会话 | `pages/coach-chat` | 真人教练的文字、语音、图片、视频和训练计划 |
| 申请教练 | `pages/coach-apply` | 教练入驻申请与材料上传 |
| 签到日历 | `pages/checkin-calendar` | 累计签到与打卡日历 |
| VIP | `pages/vip` | 会员权益与开通 |
| 我的 | `pages/profile` | 个人中心 |
| 资料编辑 | `pages/profile-edit` | 昵称、身高体重、头像 |
| 登录 | `pages/login` | 微信登录、账号密码、[短信找回密码](docs/sms-recovery.md) |
| 注册 | `pages/auth` | 确认微信昵称或创建账号，身体资料在个人资料页选填 |

### 管理端

| 页面 | 路径 | 说明 |
| --- | --- | --- |
| 管理后台 | `pages/admin` | 数据大盘、教练申请审核 |
| 用户管理 | `pages/admin-users` | 用户列表与检索 |
| 用户详情 | `pages/admin-user-detail` | 用户资料与角色变更 |
| 教练申请详情 | `pages/admin-coach-detail` | 申请材料审核 |

## 目录结构

```
VersionSportMiniProgram/
├── app.js                    # 组合根：恢复会话、安装埋点、接管 401 失效处理
├── app.json                  # 页面注册与窗口配置
├── app.wxss                  # 全局样式与设计变量
├── core/                     # 与页面无关的基础设施
│   ├── http.js               # 请求/上传、错误分类、401 会话失效回调
│   ├── session.js            # 登录态唯一来源与本地持久化
│   ├── tracking.js           # 使用埋点与 Page 包装
│   ├── ui.js                 # 统一提示与错误文案
│   └── auth-guard.js         # 管理端身份校验
├── services/                 # 按业务域拆分的接口函数
│   ├── auth.js / user.js
│   ├── analysis.js / records.js / checkins.js
│   ├── training.js / coach.js / ai-coach.js
│   ├── measurements.js / slim.js / privacy.js
│   └── energy.js / vip.js / admin.js / usage.js
├── utils/                    # 工具、常量、展示模型与平台适配
│   ├── config.js             # 环境判定与接口地址
│   ├── media.js              # 媒体地址与头像地址解析
│   ├── exercises.js          # 动作定义与评分档位
│   ├── energy.js / foods.js  # 热量计算与食物数据
│   ├── analysis-result.js    # 分析结果展示模型
│   ├── labels.js             # 身份 / 登录方式等统一文案
│   ├── coach-materials.js    # 教练申请材料整理
│   ├── chat-layout.js / coach-status.js
│   ├── websocket.js          # 实时反馈长连接
│   ├── wechat-auth.js        # wx.login 与微信登录可用性
│   └── root-nav.js           # 根页面导航栈管理
├── styles/chat.wxss          # 教练对话与会话页共用样式
├── components/root-nav/      # 自定义底部导航（首页 / 运动 / 饮食 / 我的）
├── pages/                    # 29 个页面
├── tests/                    # Node 单元测试与结构校验（不随小程序打包）
├── docs/architecture.md      # 分层架构、数据流与技术债说明
├── package.json              # 仅开发期测试脚本，无运行时依赖
├── images/                   # 图标与动作示意图
└── project.config.json       # 项目配置（AppID 填这里）
```

导航说明：项目**未使用原生 tabBar**，而是用 `components/root-nav` 自绘底栏，配合 `utils/root-nav.js` 的 `openRootPage()` 维护页面栈（同级切换用 redirectTo，跨根用 reLaunch）。

## 架构与分层

- 页面只处理视图状态与事件，通过 `services/*` 调用接口，通过 `core/session.js` 读取当前登录态。
- `core/http.js` 负责 `wx.request` / `wx.uploadFile`、错误分类与 401 会话失效；`services/*` 只描述接口路径与参数。
- `core/tracking.js` 仅在已登录且开启埋点时记录页面访问与交互，开发环境默认关闭。实时训练按开始、结束和保存成功分别上报，相机帧和 WebSocket 消息不会记为点击。
- 共享的展示逻辑放在 `utils/`，共享样式放在 `styles/`；页面之间不互相 `require`。详见[架构说明](docs/architecture.md)。

## 运行

1. 按[后端启动指南](../VersionSport/SETUP_GUIDE.md)启动 API 和数据库。
2. 在微信开发者工具中导入本目录。使用应用 AppID 或工具支持的测试模式。模拟器默认访问 `LOCAL_DEV_HOST` 指定的 `127.0.0.1:8001`，仅在本地调试时勾选「不校验合法域名」。
3. 用账号密码注册并登录，手机号可留空。查看「运动」「运动记录」和签到。真实微信登录需要在工具里使用自己的小程序 AppID，并在后端 `.env` 填写同一个应用的 AppID 与 AppSecret。
4. 真机开发版读取 [utils/config.js](utils/config.js) 的 `DEVICE_API_BASE`。局域网调试时填电脑的完整地址，如 `http://192.168.1.23:8001`，后端要监听该 IP 并在 `TRUSTED_HOSTS` 中允许它。也可填 HTTPS 测试域名，留空时复用 `RELEASE_API_BASE`。体验版和正式版仅使用 `RELEASE_API_BASE` 指定的 HTTPS 域名。详见[真机调试与服务器连接](docs/device-network.md)。

## 训练评分与保存

在「运动」中选择动作和训练方式。使用本项目配套后端时，评分和保存方式如下。

| 训练方式 | 评分依据 | 保存方式 |
| --- | --- | --- |
| 拍照快评 | 照片中可见的静态姿势，不推算速度、完整动作次数或支撑时长 | 后端尝试保存，记录时长为零 |
| 录完再分析 | 视频中的完整动作或有效支撑时长 | 后端尝试保存，结果页显示实际保存状态 |
| 边练边看 | 动态动作显示已完成动作的均分，平板支撑显示当前姿势分。结束后显示本次汇总 | 结束后点「保存训练」，保存失败可重试 |

拍照时请按页面提示展示动作的关键姿势。若只拍到动态动作的起点，页面会提示重拍。

视频和实时训练使用后端返回的 `summary`。深蹲等动态动作从起始姿势到达目标位置再回到起点后计一次，每次等权计分。平板支撑按有效时长加权计分，保存时只记完整秒数。没有完成一次往返或有效支撑不足 1 秒时，不保存该次训练。

手动结束实时训练后，页面最多等待 1.2 秒接收已发出的最后一帧反馈。超时后保留已有成绩。会话失效、切换账号或重新登录会清除尚未保存的成绩。

## 测试与校验

需要 Node.js 18 或更新版本，仅用于开发检查；小程序运行不依赖 npm 包。在 `VersionSportMiniProgram` 目录执行：

```bash
npm test        # 单元测试、模拟页面流程与结构校验
npm run check   # 仅运行结构校验
node --test tests/session.test.js tests/avatar.test.js tests/tracking.test.js tests/realtime-score.test.js
```

- 上述第三条命令单独运行会话、头像、交互埋点和实时训练测试。测试用内存模拟微信存储、相机与网络，覆盖存储异常、并发 401、头像上传失败、连续帧上报、成绩汇总和保存重试。真机相机授权与实际网络连接仍需在微信中验证。
- `npm test` 还覆盖请求错误分类、接口服务、日期与热量工具、分析结果模型和教练展示工具。
- 结构校验覆盖页面四件套登记、组件引用、页面跳转路径、WXML 事件处理器、`require` / 解构导入、JS/JSON 语法和 `app.js` 兼容入口。
- 测试与文档已通过 `project.config.json` 的 `packOptions.ignore` 排除，不会进入小程序包。

## 每日热量

首页点「记饮食」可直接添加今天的记录。进入「饮食」后，点顶部日期查看或补记往日饮食，点餐次可添加食物，点已有食物可编辑或删除。记录按北京时间分日。

1. **找食物**。按分类筛选，输入名称、别名、拼音或首字母。选择食物后可点选常用克数或输入实际重量，点「加入本餐」。只记一项时可以直接点「只存这一项」。找不到的菜品可用「手动填写」沿用搜索词。
2. **复用常吃的餐食**。在日记点「复用餐食」，或在录入页点「常吃与历史」。常吃食物按本人最近 20 餐中出现的餐数排序，点「加入」沿用最近一份，点名称可改份量。「整餐加入」会把所选餐食追加到当前清单。每餐按日期和餐次分组，超过 30 项时只提供最近 30 项，并在页面标注。
3. **核对和保存**。点「查看清单」可修改或移除食物。确认目标日期、餐次和合计后，一次最多保存 30 项。已保存的食物仍可逐项编辑或删除。清单只保留在当前页面，离开页面后不保留草稿。

- **饮食摄入**按早餐、午餐、晚餐、加餐合计。常用食物以可食部分的克数换算，饮品也按重量记录。品种、烹调方式和额外用油会影响结果。手动填写时输入实际吃掉这一份的总千卡数，重量仅作备注。[食物数据及出处](utils/foods.js)
- **运动消耗**逐条按（MET − 1）× 保存训练时的体重（公斤）× 时长（小时）估算。按动作汇总并保留一位小数，再合计各动作的千卡。结果只代表运动带来的额外消耗，不包含静息代谢或其他日常活动。缺少训练时体重时保留时长、显示无法估算。修改体重仅影响之后保存的训练。
- **统计范围**包括已保存的计时训练、视频训练和计划打卡中手动确认的部分。照片快评、无时长记录及未设置 MET 的动作不参与估算。打卡时可勾选属于计划的实练，已覆盖的动作不重复补记。详情见[第一阶段的升级与验收说明](docs/phase-one.md)。

运动强度取自 [2024 Adult Compendium](https://pacompendium.com/conditioning-exercise/)。深蹲、弓步蹲和俯卧撑按一般自重训练估算，平板支撑按轻强度核心训练，开合跳按较高强度徒手操，肩上推举和二头弯举按一般阻力训练。具体参数见 [energy.py](../VersionSport/energy.py)。[扣除静息能耗的计算口径](https://link.springer.com/article/10.1186/1479-5868-8-110)

## 接口约定

切换后端地址后需重新登录。登录或换号时，只有本地成功保存新令牌后才切换会话。旧请求迟到的 401 不会影响新会话。退出或会话失效时，应用先清空内存，再尝试删除或覆盖本地登录缓存。两种方式都失败时，应用会提示本机可能仍保留登录信息。

资料编辑页先通过 `/user/profile/update` 保存基本信息，选了新头像时再通过 `/user/avatar/upload` 上传。上传失败时保留原头像和已保存的其他资料。教练名片、已绑定教练和教练详情统一解析头像地址，缺少头像时显示默认图片。

服务启动时自动创建 `meal_entries` 表。热量接口按登录会话识别用户，`GET /energy/day?date=YYYY-MM-DD` 返回日汇总、食物和分动作记录。单条新增使用 `POST /energy/meals`，编辑和删除分别使用 `PUT` 和 `DELETE /energy/meals/{id}`。

批量保存和复用需同步更新后端，无需修改原有表结构。`GET /energy/meals/recent` 查询本人的最近餐食，使用 MySQL 8 或兼容的窗口函数。`POST /energy/meals/batch` 接受日期、餐次、`client_record_key` 和 `items` 数组，每项包含食物名称、总千卡数及可选的数量和单位。一次写入同一事务，某项失败时整批回滚。网络响应丢失时点「重试保存」会复用同一请求键和原内容。若原批次已部分删除或修改，服务会拒绝覆盖，需返回核对。请求键随食物记录保存，整批删除后再次提交原请求会重新创建记录。

AI 对话仅在本次小程序进程的当前登录会话中保留最近 80 条消息。退出账号或手动清空对话后无法再查看。真人教练聊天记录由服务端提供。

AI 教练的回复会标注来源。可先问「如何正确做深蹲」，再问「那怎么呼吸」。问「今天摄入和消耗多少千卡」时，教练读取当前账号的热量记录。云端次数用完后，仍可使用本地问答。迁移后端时请参阅[中文教练配置](../VersionSport/SETUP_GUIDE.md#中文教练)。

## 编码规范

- 所有源码 **UTF-8 无 BOM**
- 中文文案直接写中文字符，不使用 `\uXXXX` 转义
- 页面事件绑定名必须与 `.js` 中的方法同名
- 共享逻辑放在 `core/`、`services/` 或 `utils/`，共享样式放在 `styles/`；`pages/` 下只保留页面本身
