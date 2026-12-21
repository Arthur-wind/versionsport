# VersionSport · AI 运动识别与纠正平台

> 一套完整的 **微信小程序 + FastAPI 后端** 运动健身系统：用 MediaPipe 做人体姿态识别与动作评分，配合 AI 教练、真人教练绑定、训练计划、打卡签到和运营后台。

<p>
  <img alt="WeChat" src="https://img.shields.io/badge/微信小程序-原生-07C160">
  <img alt="FastAPI" src="https://img.shields.io/badge/后端-FastAPI-009688">
  <img alt="MediaPipe" src="https://img.shields.io/badge/姿态识别-MediaPipe-FF6F00">
  <img alt="MySQL" src="https://img.shields.io/badge/数据库-MySQL-4479A1">
</p>

---

## 目录

- [项目概览](#项目概览)
- [功能特性](#功能特性)
- [技术栈](#技术栈)
- [目录结构](#目录结构)
- [快速开始](#快速开始)
- [配置说明](#配置说明)
- [API 概览](#api-概览)
- [数据库](#数据库)
- [部署与体验版](#部署与体验版)
- [开发说明](#开发说明)

---

## 项目概览

| 模块 | 目录 | 技术 | 说明 |
| --- | --- | --- | --- |
| 小程序前端 | `VersionSportMiniProgram/` | 微信原生框架（WXML/WXSS/JS） | 面向普通用户、教练和管理员 |
| 后端服务 | `VersionSport/` | FastAPI + Uvicorn | REST 接口和 WebSocket |
| 视觉算法 | `VersionSport/vision_core.py`、`exercise_analyzers.py` | MediaPipe + OpenCV | 姿态关键点、关节角度、动作计数与分项评分 |
| 运营后台 | `VersionSport/admin.html` | 原生 HTML/JS | 用户管理、教练审核、数据大盘 |

前后端通过 HTTPS 通信，小程序生产域名走 Nginx 反向代理，上传文件与头像落在 `/static/uploads/` 下。

---

## 功能特性

### 用户端（小程序）

- **AI 动作识别**：拍摄或从相册选择图片 / 视频，上传后由 MediaPipe 分析动作角度、幅度、速度与对称性，输出评分和逐条改进建议。
- **实时纠正**按动作提示机位和被遮挡的部位，显示可见关键点数、关节角度、回传帧率、动作阶段和成绩。[捕捉规则与验证](VersionSportMiniProgram/docs/ai-follow.md)
- **支持动作**：深蹲、俯卧撑、平板支撑、弓步蹲、开合跳、肩推、二头弯举，共 7 类。
- **AI 教练**：接入大模型对话（默认 Qwen），提供训练建议与答疑。
- **真人教练体系**：教练申请、学员绑定、教练会话（文字 / 图片 / 视频）。
- **训练计划**：模板库、自建计划、教练下发计划、完成打卡。
- **连续跟练和身体趋势**向所有登录用户开放。普通计划可选[AI 动作捕捉](VersionSportMiniProgram/docs/ai-follow.md)或仅计时。个人减脂排程和每周减脂报告仅限 VIP。[查看第二阶段功能与验收方法](VersionSportMiniProgram/docs/phase-two.md)
- **运动记录与统计**：历史记录、按时间维度的汇总统计、签到日历。
- **饮食与营养管理**支持按餐记录热量、蛋白质、碳水和脂肪，查看七日趋势。40 种食物可按克数换算，支持手填和整餐复用。运动额外消耗按训练时的体重与时长估算。[计算方式及接口](VersionSportMiniProgram/README.md#每日热量) · [食物数据出处](VersionSportMiniProgram/docs/food-sources.md)
- **隐私与数据**可管理相机、照片和视频上传、云端 AI、使用统计、教练共享、训练记录删除和账号注销。[查看第一阶段的升级与验收说明](VersionSportMiniProgram/docs/phase-one.md)
- **账号体系**：微信一键登录 / 账号密码登录与注册、资料编辑、头像上传、用训练金币兑换会员。

### 管理端

- 平台数据大盘（用户数、活跃、使用量、角色分布、日 / 月趋势图）
- 用户列表与详情、角色变更（普通 / VIP / 教练 / 管理员）
- 教练入驻申请审核（通过 / 驳回 + 审核意见）

---

## 技术栈

**小程序**：微信原生框架，自定义 `root-nav` 底部导航组件（未使用原生 tabBar）；`core/` 提供请求、会话与埋点基础设施，`services/` 按业务域封装接口，`utils/websocket.js` 负责长连接封装。

**后端**：

| 依赖 | 版本 | 用途 |
| --- | --- | --- |
| fastapi | 0.135.1 | Web 框架 |
| uvicorn | 0.41.0 | ASGI 服务器 |
| mediapipe | 0.10.20 | 人体姿态关键点 |
| opencv-python | 4.10.0.84 | 图像 / 视频帧处理 |
| numpy | 1.26.4 | 数值计算 |
| mysql-connector-python | 9.3.0 | 数据库访问 |
| python-multipart | 0.0.20 | 文件上传 |
| websockets | 16.0 | 实时推流 |
| pydantic | 2.12.5 | 数据校验 |

**评分模型**按动作设置权重。视频和实时训练按完整往返次数或有效支撑时长计分，照片仅评价画面中的姿势。详见[评分规则与验证方法](VersionSport/README.md#评分算法)。

---

## 目录结构

```
.
├── VersionSportMiniProgram/          # 微信小程序
│   ├── app.js / app.json / app.wxss  # 组合根、页面注册、全局样式
│   ├── components/root-nav/          # 自定义底部导航组件
│   ├── pages/                        # 29 个页面
│   │   ├── index/                    # 首页
│   │   ├── exercise/                 # 运动选择
│   │   ├── realtime/                 # 实时纠正（相机 + WebSocket）
│   │   ├── analysis/                 # 分析结果
│   │   ├── history/                  # 运动记录
│   │   ├── training-plan*/           # 训练计划与编辑器
│   │   ├── coach*/                   # AI 教练、教练详情、会话、申请
│   │   ├── checkin-calendar/         # 签到日历
│   │   ├── vip/                      # VIP 入口
│   │   ├── profile*/                 # 我的 / 资料编辑
│   │   ├── login/ auth/              # 登录与认证
│   │   └── admin*/                   # 管理后台三个页面
│   ├── core/                         # 请求、会话、埋点、UI 与管理端守卫
│   ├── services/                     # 按业务域拆分的接口函数
│   ├── utils/
│   │   ├── config.js                 # 环境与接口地址
│   │   ├── media.js                  # 媒体与头像地址解析
│   │   ├── exercises.js              # 动作定义与评分映射
│   │   ├── energy.js / foods.js      # 热量计算与食物数据
│   │   ├── analysis-result.js        # 分析结果展示模型
│   │   ├── labels.js / coach-materials.js
│   │   ├── chat-layout.js / coach-status.js
│   │   ├── websocket.js              # WebSocket 管理
│   │   ├── wechat-auth.js            # 微信登录
│   │   └── root-nav.js               # 根页面导航栈
│   ├── styles/chat.wxss              # 教练会话共用样式
│   ├── tests/                        # Node 单元测试与结构校验（不打包）
│   ├── docs/architecture.md          # 小程序架构说明
│   └── images/                       # 图标与动作示意图
│
├── VersionSport/                     # 后端服务
│   ├── api_server.py                 # FastAPI 主服务与路由注册
│   ├── workout_records.py            # 训练场次、评分与管理端统计规则
│   ├── privacy.py                    # 用户数据管理、教练解绑、注销
│   ├── vision_core.py                # 姿态检测 / 角度计算 / 评分
│   ├── exercise_analyzers.py         # 各动作分析器
│   ├── motion_scoring.py             # 完整动作、有效时长和分项汇总
│   ├── admin_support.py              # 管理后台支撑逻辑
│   ├── admin.html                    # 运营后台页面
│   ├── requirement*.txt              # 依赖清单
│   ├── .env.example                  # 环境变量模板
│   ├── deploy/                       # systemd + Nginx 部署文件
│   └── uploads/                      # 用户上传（运行期生成）
│
├── versionsport_db_full.sql          # 建库建表脚本
└── mock_admin_data.sql               # 管理后台演示数据
```

---

## 快速开始

1. 按[后端本地启动指南](VersionSport/SETUP_GUIDE.md)准备 64 位 Python 3.12 和 MySQL，使用 `VersionSport/schema.sql` 初始化数据库。
2. 启动后端后访问 `http://127.0.0.1:8001/health`，确认 `status` 为 `healthy`，`database_status` 为 `connected`。
3. 用微信开发者工具导入 `VersionSportMiniProgram`。模拟器默认连接 `http://127.0.0.1:8001`，在本地设置中勾选「不校验合法域名」。
4. 先用账号密码注册并登录。在「运动」选择动作，上传一张人体清晰入镜的照片或一条不超过 30 秒的视频。完成分析后，在「运动记录」确认成绩，然后到首页签到。
5. 真机开发版可通过 `DEVICE_API_BASE` 连接同一局域网的电脑或 HTTPS 测试域名。体验版和正式版使用 `RELEASE_API_BASE`。详见[真机调试与服务器连接](VersionSportMiniProgram/docs/device-network.md)。微信登录需要在后端配置同一小程序的 AppID 和 AppSecret。

## 配置说明

复制 `VersionSport/.env.example` 为同目录的 `.env`。服务会读取该文件，系统环境变量优先。

| 变量 | 用途 |
| --- | --- |
| `HOST` / `PORT` | API 监听地址和端口，默认 `127.0.0.1:8001` |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | 本地或部署环境的数据库连接 |
| `WECHAT_APP_ID` / `WECHAT_APP_SECRET` | 微信注册和登录使用的小程序凭证 |
| `AI_API_KEY` / `AI_MODEL` / `AI_API_BASE_URL` | 可选云端问答。未配置密钥时使用中文动作指南和本地模型 |
| `COACH_LOCAL_MODEL` | 可选的本地 GGUF 模型路径，详见[中文教练配置](VersionSport/SETUP_GUIDE.md#中文教练) |
| `APP_SESSION_TTL_HOURS` | 小程序登录有效期，默认 168 小时 |
| `MEDIA_SIGNING_KEY` | 私有附件链接的签名密钥。多进程部署时各进程使用同一密钥 |
| `ALLOWED_ORIGINS` / `TRUSTED_HOSTS` | 允许的网页来源和 API 主机名 |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | 选填，配置后初始化运营后台账号 |

## API 概览

主要接口如下。需登录的接口使用 `Authorization: Bearer <token>`。

| 模块 | 路径前缀 | 示例 |
| --- | --- | --- |
| 健康检查 | `/health`、`/database/check` | `GET /health` |
| 认证 | `/auth/*` | `POST /auth/wechat_login`、`POST /auth/account_login` |
| 用户 | `/user/*` | `GET /user/profile`、`POST /user/avatar/upload` |
| 运动分析 | `/analyze_*` | `POST /analyze_image`、`POST /analyze_video`、`POST /analyze_frame` |
| 运动记录 | `/exercise_records/*`、`/save_exercise_record` | `GET /exercise_records/summary` |
| 动作捕捉 | `/ws/analyze/*`、`/ws/follow/*` | 实时纠正与计划跟练 |
| 饮食与营养 | `/energy/*` | `GET /energy/day`、`GET /energy/week`、`POST /energy/meals/batch` |
| 签到 | `/checkins/*` | `GET /checkins/calendar` |
| 训练计划 | `/training-plans/*` | `POST /training-plans` |
| AI 教练 | `/ai/coach/chat` | `POST /ai/coach/chat` |
| 教练体系 | `/coach/*` | `GET /coach/cards`、`POST /coach/binding/request` |
| VIP | `/vip/*` | `GET /vip/overview` |
| 数据埋点 | `/app/usage/track` | `POST /app/usage/track` |
| 管理后台 | `/admin/app/*` | `GET /admin/app/overview` |
| 静态文件 | `/static/uploads/*` | 头像、聊天图片 |

完整的交互式文档在后端启动后访问 `http://127.0.0.1:8001/docs`。

---

## 数据库

新环境使用 `VersionSport/schema.sql` 建立基础表，后端启动时会补齐训练计划、签到、教练申请和登录会话等表。仓库根目录的 SQL 导出和模拟管理数据用于历史恢复或演示。已有数据库先备份，再在测试库演练升级。

本次先更新后端，再更新小程序。已有 `meal_entries` 表首次升级需要 `ALTER` 权限，启动时自动补齐三个可空的营养素字段，旧记录保留。检查 `/health` 的 `schema_ready` 及数据库连接状态。

登录接口签发可退出的会话，后端从会话确定操作账号。历史密码会在账号正常登录后迁移为带随机盐的密码哈希。用户上传的运动照片和视频用于本次分析，数据库保存训练成绩。教练申请材料仅供申请人和审核员查看，聊天附件需要从会话获取临时链接。

## 部署与体验版

`VersionSport/deploy/` 提供 systemd 和 Nginx 配置示例。将后端和数据库部署到自己的服务器，用自己的域名配置 TLS，在小程序中填写 `RELEASE_API_BASE`，并在微信公众平台登记同一域名的请求、上传、下载和 WebSocket 地址。

提交审核前，用开发者工具生成体验版，在真机上验证微信登录、相机和相册授权、实时纠正、训练历史和退出后重新登录。按实际处理的数据配置小程序隐私保护指引，启用真人教练之前核对申请材料的收集范围和保留期限。[微信小程序开发文档](https://developers.weixin.qq.com/miniprogram/dev/framework/)

## 开发说明

- 所有源码统一 **UTF-8 无 BOM**；中文文案使用直接中文字符，不使用 `\uXXXX` 转义。
- 小程序所有页面在 `app.json` 中注册；新增页面需同时提供 `.js` / `.json` / `.wxml` / `.wxss` 四件套。
- 页面事件绑定名需在对应 `.js` 中存在实现，否则点击无响应。
- `app.js` 是小程序组合根；`core/tracking.js` 包装全局 `Page` 自动为交互方法埋点（`/app/usage/track`），开发环境默认关闭。
- 小程序架构与分层说明见 [小程序架构说明](VersionSportMiniProgram/docs/architecture.md)；改动后可在 `VersionSportMiniProgram/` 运行 `npm test`。

---

## 作者

[@Arthur-wind](https://github.com/Arthur-wind)

## License

未声明许可证。如需公开发布，建议补充 MIT 或 Apache-2.0。
