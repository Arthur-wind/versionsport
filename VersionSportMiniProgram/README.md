# VersionSportMiniProgram · 微信小程序前端

AI 运动识别与纠正平台的用户端，配合 `../VersionSport` 的 FastAPI 后端使用。

## 页面（21 个）

### 用户端

| 页面 | 路径 | 说明 |
| --- | --- | --- |
| 首页 | `pages/index` | 今日统计、功能入口、快捷动作 |
| 运动 | `pages/exercise` | 动作选择，进入拍摄 / 上传分析 |
| 实时纠正 | `pages/realtime` | 相机采集 + WebSocket 实时反馈 |
| 分析结果 | `pages/analysis` | 评分明细、改进建议、保存记录 |
| 运动记录 | `pages/history` | 历史记录与维度统计 |
| 训练计划 | `pages/training-plan` | 我的计划、模板库 |
| 创建训练 | `pages/training-plan-editor` | 自定义训练计划 |
| AI 教练 | `pages/coach` | 大模型对话答疑 |
| 教练详情 | `pages/coach-detail` | 教练资料与绑定入口 |
| 教练会话 | `pages/coach-chat` | 与真人教练的文字 / 图片 / 视频沟通 |
| 申请教练 | `pages/coach-apply` | 教练入驻申请与材料上传 |
| 签到日历 | `pages/checkin-calendar` | 累计签到与打卡日历 |
| VIP | `pages/vip` | 会员权益与开通 |
| 我的 | `pages/profile` | 个人中心 |
| 资料编辑 | `pages/profile-edit` | 昵称、身高体重、头像 |
| 登录 | `pages/login` | 微信一键登录 / 账号密码 |
| 认证 | `pages/auth` | 补充认证信息 |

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
├── app.js                    # 全局入口，重写 Page 实现自动埋点
├── app.json                  # 页面注册与窗口配置
├── app.wxss                  # 全局样式与设计变量
├── components/root-nav/      # 自定义底部导航（首页 / 运动 / 我的）
├── pages/                    # 21 个页面
├── utils/
│   ├── api.js                # 请求封装：错误分类、超时、上传重试
│   ├── config.js             # 环境判定与接口地址
│   ├── websocket.js          # 实时反馈长连接
│   ├── wechat-auth.js        # wx.login 换取会话
│   ├── exercises.js          # 动作定义与评分档位
│   └── root-nav.js           # 根页面导航栈管理
├── images/                   # 图标与动作示意图
└── project.config.json       # 项目配置（AppID 填这里）
```

导航说明：项目**未使用原生 tabBar**，而是用 `components/root-nav` 自绘底栏，配合 `utils/root-nav.js` 的 `openRootPage()` 维护页面栈（同级切换用 redirectTo，跨根用 reLaunch）。

## 运行

1. 微信开发者工具打开本目录
2. `project.config.json` 填入自己的 AppID
3. 本地联调：`utils/config.js` 中将 `FORCE_LOCAL_DEV` 设为 `true`，`LOCAL_DEV_HOST` 改成电脑局域网 IP（如 `192.168.1.10:8001`）
4. 开发者工具「详情 → 本地设置」勾选 **不校验合法域名**
5. 确保后端已启动（默认 8001）

真机预览需在微信公众平台配置合法域名：`request`、`uploadFile`、`downloadFile`、`socket`。

## 接口约定

所有请求经 `utils/api.js` 发出，返回结构统一为 `{ success, message, ...data }`，错误按 `NETWORK_TIMEOUT` / `NETWORK_UNREACHABLE` / `INVALID_DOMAIN` / `TLS_ERROR` 分类并给出可读提示。

## 编码规范

- 所有源码 **UTF-8 无 BOM**
- 中文文案直接写中文字符，不使用 `\uXXXX` 转义
- 页面事件绑定名必须与 `.js` 中的方法同名
