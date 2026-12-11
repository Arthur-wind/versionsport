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
- [部署](#部署)
- [安全说明](#安全说明)
- [开发说明](#开发说明)

---

## 项目概览

| 模块 | 目录 | 技术 | 说明 |
| --- | --- | --- | --- |
| 小程序前端 | `VersionSportMiniProgram/` | 微信原生框架（WXML/WXSS/JS） | 21 个页面，面向普通用户、教练、管理员三类角色 |
| 后端服务 | `VersionSport/` | FastAPI + Uvicorn | 53 个 REST 接口 + WebSocket，约 5,800 行 |
| 视觉算法 | `VersionSport/vision_core.py`、`exercise_analyzers.py` | MediaPipe + OpenCV | 姿态关键点、关节角度、动作计数与四维评分 |
| 运营后台 | `VersionSport/admin.html` | 原生 HTML/JS | 用户管理、教练审核、数据大盘 |

前后端通过 HTTPS 通信，小程序生产域名走 Nginx 反向代理，上传文件与头像落在 `/static/uploads/` 下。

---

## 功能特性

### 用户端（小程序）

- **AI 动作识别**：拍摄或从相册选择图片 / 视频，上传后由 MediaPipe 分析动作角度、幅度、速度与对称性，输出评分和逐条改进建议。
- **实时纠正**：`<camera>` 采集 + WebSocket 推帧，边做边反馈当前得分、计数与阶段（上升 / 下降）。
- **支持动作**：深蹲、俯卧撑、平板支撑、弓步蹲、开合跳、肩推、二头弯举，共 7 类。
- **AI 教练**：接入大模型对话（默认 Qwen），提供训练建议与答疑。
- **真人教练体系**：教练申请、学员绑定、教练会话（文字 / 图片 / 视频）。
- **训练计划**：模板库、自建计划、教练下发计划、完成打卡。
- **运动记录与统计**：历史记录、按时间维度的汇总统计、签到日历。
- **账号体系**：微信一键登录 / 账号密码登录与注册、资料编辑、头像上传、VIP 开通入口。

### 管理端

- 平台数据大盘（用户数、活跃、使用量、角色分布、日 / 月趋势图）
- 用户列表与详情、角色变更（普通 / VIP / 教练 / 管理员）
- 教练入驻申请审核（通过 / 驳回 + 审核意见）

---

## 技术栈

**小程序**：微信原生框架，自定义 `root-nav` 底部导航组件（未使用原生 tabBar），统一 `utils/api.js` 请求层，`utils/websocket.js` 长连接封装。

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

**评分模型**：动作角度 40% + 动作幅度 30% + 动作速度 20% + 身体对称性 10%。

---

## 目录结构

```
.
├── VersionSportMiniProgram/          # 微信小程序
│   ├── app.js / app.json / app.wxss  # 全局入口、页面注册、全局样式
│   ├── components/root-nav/          # 自定义底部导航组件
│   ├── pages/                        # 21 个页面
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
│   ├── utils/
│   │   ├── api.js                    # 统一请求封装（含错误分类与重试）
│   │   ├── config.js                 # 环境与接口地址
│   │   ├── websocket.js              # WebSocket 管理
│   │   ├── wechat-auth.js            # 微信登录
│   │   ├── exercises.js              # 动作定义与评分映射
│   │   └── root-nav.js               # 根页面导航栈
│   └── images/                       # 图标与动作示意图
│
├── VersionSport/                     # 后端服务
│   ├── api_server.py                 # FastAPI 主服务（全部路由）
│   ├── vision_core.py                # 姿态检测 / 角度计算 / 评分
│   ├── exercise_analyzers.py         # 各动作分析器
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

### 环境要求

- Python 3.10+（开发环境实测 3.13）
- MySQL 8.0+
- 微信开发者工具（基础库 2.24.4 及以上）
- 一个已注册的小程序 AppID

### 1. 启动后端

```bash
cd VersionSport

# 创建虚拟环境
python -m venv .venv
# Windows
.venv\Scripts\activate
# macOS / Linux
source .venv/bin/activate

pip install -r requirements.txt

# 复制并填写环境变量
copy .env.example .env      # Windows
cp .env.example .env        # macOS / Linux

python api_server.py        # 默认监听 8001
```

启动后访问 `http://127.0.0.1:8001/health`，返回 `{"status":"healthy"}` 即为正常。

### 2. 初始化数据库

```bash
mysql -u root -p < versionsport_db_full.sql
# 可选：导入管理后台演示数据
mysql -u root -p versionsport_db < mock_admin_data.sql
```

### 3. 运行小程序

1. 用微信开发者工具打开 `VersionSportMiniProgram` 目录
2. 在 `project.config.json` 中填入自己的 AppID
3. 本地联调时修改 `utils/config.js`：把 `FORCE_LOCAL_DEV` 置为 `true`，并将 `LOCAL_DEV_HOST` 改成自己电脑的局域网 IP（真机调试需同一网段）
4. 开发者工具「详情 → 本地设置」勾选 **不校验合法域名**
5. 编译运行

> 真机预览前，需要在微信公众平台把后端域名加入 **request / uploadFile / downloadFile / socket** 四类合法域名。

---

## 配置说明

后端全部配置走 `.env`：

| 变量 | 说明 | 示例 |
| --- | --- | --- |
| `HOST` / `PORT` | 监听地址与端口 | `127.0.0.1:8001` |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | MySQL 连接 | `versionsport_db` |
| `DB_POOL_SIZE` | 连接池大小 | `5` |
| `WECHAT_APP_ID` / `WECHAT_APP_SECRET` | 小程序凭证，用于 `jscode2session` | — |
| `AI_API_BASE_URL` / `AI_API_KEY` / `AI_MODEL` | 大模型服务（兼容 OpenAI 协议） | DashScope `qwen-turbo` |
| `ALLOWED_ORIGINS` / `TRUSTED_HOSTS` | CORS 与可信主机 | 生产域名 |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | 管理后台账号 | — |

小程序端配置集中在 `utils/config.js`：`API_BASE`、`WS_BASE`、各类超时与评分档位。

---

## API 概览

后端共 53 个接口，按模块划分：

| 模块 | 路径前缀 | 示例 |
| --- | --- | --- |
| 健康检查 | `/health`、`/database/check` | `GET /health` |
| 认证 | `/auth/*` | `POST /auth/wechat_login`、`POST /auth/account_login` |
| 用户 | `/user/*` | `GET /user/profile`、`POST /user/avatar/upload` |
| 运动分析 | `/analyze_*` | `POST /analyze_image`、`POST /analyze_video`、`POST /analyze_frame` |
| 运动记录 | `/exercise_records/*`、`/save_exercise_record` | `GET /exercise_records/summary` |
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

- 引擎：MySQL 8.0，字符集 `utf8mb4`
- 建库脚本：`versionsport_db_full.sql`
- 主要表：`users`、`exercise_records`、`checkins`、`training_plans`、`coach_bindings`、`coach_binding_requests`、`coach_applications`、`chat_messages`、`vip_memberships`、`app_usage_logs`

服务启动时会自动补建教练申请、用户资料等扩展字段，因此升级时无需手工迁移。

---

## 部署

`VersionSport/deploy/` 提供了开箱即用的部署文件：

- `versionsport.service`：systemd 单元，以 `versionsport` 用户运行 `.venv` 中的 uvicorn，监听 `127.0.0.1:8001`
- `nginx.beikun.world.conf`：Nginx 反向代理 + HTTPS + 静态资源
- `bootstrap_ubuntu.sh`：Ubuntu 一键初始化

```bash
sudo cp deploy/versionsport.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now versionsport
```

---

## 安全说明

> ⚠️ **当前版本的身份校验是为内网演示设计的，公网部署前必须改造。**

现状：登录接口只返回 `user_id`，之后所有请求通过查询参数 `?user_id=` 标识身份，服务端据此判断角色。这意味着：

- 任何人构造别人的 `user_id` 即可读写其资料、聊天记录与运动数据；
- 管理员接口仅校验传入的 `user_id` 是否为 admin，存在越权风险；
- 账号密码使用无盐 SHA-256 存储。

**建议改造**：登录签发 JWT 或随机 token 并由小程序持久化，请求统一携带 `Authorization` 头，服务端从 token 解析身份、不再信任入参；密码改用 bcrypt / argon2；管理接口增加服务端角色中间件。

---

## 开发说明

- 所有源码统一 **UTF-8 无 BOM**；中文文案使用直接中文字符，不使用 `\uXXXX` 转义。
- 小程序所有页面在 `app.json` 中注册；新增页面需同时提供 `.js` / `.json` / `.wxml` / `.wxss` 四件套。
- 页面事件绑定名需在对应 `.js` 中存在实现，否则点击无响应。
- `app.js` 重写了全局 `Page`，自动为交互方法埋点（`/app/usage/track`），开发环境默认关闭。

---

## 作者

[@Arthur-wind](https://github.com/Arthur-wind)

## License

未声明许可证。如需公开发布，建议补充 MIT 或 Apache-2.0。
