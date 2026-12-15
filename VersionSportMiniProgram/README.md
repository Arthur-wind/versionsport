# VersionSportMiniProgram · 微信小程序前端

AI 运动识别与纠正平台的用户端，配合 `../VersionSport` 的 FastAPI 后端使用。

## 页面（23 个）

### 用户端

| 页面 | 路径 | 说明 |
| --- | --- | --- |
| 首页 | `pages/index` | AI 教练、签到、今日热量与训练统计 |
| 热量记录 | `pages/energy/energy` | 按日期查看饮食摄入和运动消耗 |
| 记录饮食 | `pages/energy/meal` | 食物称重换算、手动填写、编辑和删除 |
| 运动 | `pages/exercise` | 动作选择，进入拍摄 / 上传分析 |
| 实时纠正 | `pages/realtime` | 相机采集 + WebSocket 实时反馈 |
| 分析结果 | `pages/analysis` | 评分明细、改进建议、保存记录 |
| 运动记录 | `pages/history` | 历史记录与维度统计 |
| 训练计划 | `pages/training-plan` | 我的计划、模板库 |
| 创建训练 | `pages/training-plan-editor` | 自定义训练计划 |
| AI 教练 | `pages/coach` | 快捷提问、参考要点、发送失败重试 |
| 教练详情 | `pages/coach-detail` | 教练资料与绑定入口 |
| 教练会话 | `pages/coach-chat` | 真人教练的文字、语音、图片、视频和训练计划 |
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
├── components/root-nav/      # 自定义底部导航（首页 / 运动 / 热量 / 我的）
├── pages/                    # 23 个页面
├── utils/
│   ├── api.js                # 请求封装：错误分类、超时、上传重试
│   ├── config.js             # 环境判定与接口地址
│   ├── websocket.js          # 实时反馈长连接
│   ├── wechat-auth.js        # wx.login 换取会话
│   ├── exercises.js          # 动作定义与评分档位
│   ├── energy.js             # 记录日期和餐次汇总
│   ├── foods.js              # 每 100 克食物的参考热量与来源
│   └── root-nav.js           # 根页面导航栈管理
├── images/                   # 图标与动作示意图
└── project.config.json       # 项目配置（AppID 填这里）
```

导航说明：项目**未使用原生 tabBar**，而是用 `components/root-nav` 自绘底栏，配合 `utils/root-nav.js` 的 `openRootPage()` 维护页面栈（同级切换用 redirectTo，跨根用 reLaunch）。

## 运行

1. 按[后端启动指南](../VersionSport/SETUP_GUIDE.md)启动 API 和数据库。
2. 在微信开发者工具中导入本目录。使用应用 AppID 或工具支持的测试模式。开发环境默认访问 `127.0.0.1:8001`，模拟器调试时在本地设置勾选「不校验合法域名」。
3. 用账号密码注册并登录，手机号可留空。查看「运动」「运动记录」和签到。实时训练结束后点击「保存训练」。真实微信登录需要在工具里使用自己的小程序 AppID，并在后端 `.env` 填写同一个应用的 AppID 与 AppSecret。
4. 微信真机调试时，让手机和电脑使用同一局域网，修改 `utils/config.js` 的 `LOCAL_DEV_HOST`。后端要监听局域网地址，并在 `TRUSTED_HOSTS` 中允许该 IP。体验版或正式版使用 `RELEASE_API_BASE` 指定 HTTPS 域名，WebSocket 地址自动使用 WSS。后台需要配置 `request`、`uploadFile`、`downloadFile` 和 `socket` 合法域名。[小程序网络通信](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)

## 每日热量

首页点「记饮食」可直接添加今天的记录。进入「热量」后，点顶部日期查看或补记往日饮食，点餐次可添加食物，点已有食物可编辑或删除。记录按北京时间分日。

- **饮食摄入**按早餐、午餐、晚餐、加餐合计。常用食物以可食部分的克数换算，饮品也按重量记录。品种、烹调方式和额外用油会影响结果。手动填写时输入实际吃掉这一份的总千卡数，重量仅作备注。[食物数据及出处](utils/foods.js)
- **运动消耗**按（MET − 1）× 当前体重（公斤）× 训练时长（小时）估算。同一动作当天的时长合并后保留一位小数，再合计各动作的千卡。结果只代表运动带来的额外消耗，不包含静息代谢或其他日常活动。调整体重会更新历史日期的估算。缺少体重时可从「热量」进入资料页补充。
- **统计范围**包括已保存的计时训练、视频训练和完成计划时写入的训练时长。照片快评、无时长记录及未设置 MET 的动作不参与估算。完成计划时使用计划中登记的时长。如果同一场训练既另存为运动记录又完成计划，两条独立记录都会计入。

运动强度取自 [2024 Adult Compendium](https://pacompendium.com/conditioning-exercise/)。深蹲、弓步蹲和俯卧撑按一般自重训练估算，平板支撑按轻强度核心训练，开合跳按较高强度徒手操，肩上推举和二头弯举按一般阻力训练。具体参数见 [energy.py](../VersionSport/energy.py)。[扣除静息能耗的计算口径](https://link.springer.com/article/10.1186/1479-5868-8-110)

## 接口约定

`utils/api.js` 统一处理请求、上传和登录会话。切换后端地址后需重新登录。图片和视频分析成功后由服务端尝试保存记录，结果页显示实际保存状态。

服务启动时自动创建 `meal_entries` 表。热量接口按登录会话识别用户，`GET /energy/day?date=YYYY-MM-DD` 返回日汇总、食物和分动作记录。新增使用 `POST /energy/meals`，网络失败重试复用同一 `client_record_key`。编辑和删除分别使用 `PUT` 和 `DELETE /energy/meals/{id}`。

AI 对话仅在本次小程序进程的当前登录会话中保留最近 80 条消息。退出账号或手动清空对话后无法再查看。真人教练聊天记录由服务端提供。

AI 教练的回复会标注来源。可先问「如何正确做深蹲」，再问「那怎么呼吸」。问「今天摄入和消耗多少千卡」时，教练读取当前账号的热量记录。云端次数用完后，仍可使用本地问答。迁移后端时请参阅[中文教练配置](../VersionSport/SETUP_GUIDE.md#中文教练)。

## 编码规范

- 所有源码 **UTF-8 无 BOM**
- 中文文案直接写中文字符，不使用 `\uXXXX` 转义
- 页面事件绑定名必须与 `.js` 中的方法同名
