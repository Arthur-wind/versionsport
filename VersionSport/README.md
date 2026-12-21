# AI运动识别系统 - MediaPipe视觉算法实现

## 项目概述

基于MediaPipe的AI运动识别系统，支持深蹲、俯卧撑、平板支撑等动作的实时识别与评分。

## 项目结构

```
VersionSport/
├── vision_core.py              # 核心视觉处理模块
├── exercise_analyzers.py       # 运动分析器
├── motion_scoring.py           # 动作周期和评分汇总
├── form_review.py              # 近期动作质量参考
├── strength_motion.py          # 深蹲、俯卧撑的支撑点与动作行程
├── models/                     # 运行时读取的 JSON 模型
├── tools/                      # 公开数据采集、训练和对照评测
├── api_server.py              # FastAPI服务器
├── demo_enhanced.py           # 演示程序
├── demo.py                    # 简单演示
├── requirements.txt           # 依赖包
└── README.md                  # 说明文档
```

## 核心功能

### 1. 姿态识别 (vision_core.py)
- **PoseDetector**: MediaPipe人体关键点检测
- **AngleCalculator**: 关节角度计算
- **ScoringSystem**: 关节角度评分与等级

### 2. 运动分析器 (exercise_analyzers.py)
- **SquatAnalyzer**: 深蹲动作分析
- **PushupAnalyzer**: 俯卧撑动作分析
- **PlankAnalyzer**: 平板支撑分析
- **LungeAnalyzer**、**ShoulderPressAnalyzer**、**BicepCurlAnalyzer**、**JumpingJackAnalyzer** 分别处理弓步蹲、肩上推举、二头弯举和开合跳。

### 3. API服务器 (api_server.py)
- REST API接口
- WebSocket实时通信
- 支持小程序集成

## 技术特点

### 评分算法

在小程序中选择训练动作后，后端使用 MediaPipe 的二维关节位置评估该动作。相机尽量保持水平，画面内只留一名训练者。侧拍时允许用一侧完整的关节链评估深蹲、俯卧撑等动作。弓步蹲需要看清前后腿，开合跳需要看清双手和双脚。画面外的点、可见度低于 0.55 的点和无法形成有效夹角的点不参与计算。

| 动作 | 计数或计时依据 | 分项权重（%） |
| --- | --- | --- |
| 深蹲 | 站立、屈膝下蹲再回位，结合膝髋角度、肩髋相对脚踝的下降和双脚稳定性 | 角度 50、幅度 30、节奏 15、对称 5 |
| 俯卧撑 | 支撑、下放再撑起，结合肘角与肩部相对手腕和脚踝的下降。正面上肢模式不评估肩髋踝对齐 | 角度 40、幅度 25、节奏 15、对称 10、对齐 10 |
| 弓步蹲 | 检查前后分腿，前膝从 ≥150° 到 ≤105° 再回位 | 角度 45、幅度 25、节奏 15、对齐 15 |
| 肩上推举 | 肘角从 ≤110° 到 ≥155° 再回落，同时检查手臂上举 | 角度 40、幅度 20、节奏 15、对称 10、对齐 15 |
| 二头弯举 | 肘角从 ≥150° 到 ≤75° 再伸臂，顶点手腕高于肘。交替弯举每侧分别计次，同时弯举计一次 | 角度 40、幅度 25、节奏 15、对称 10、对齐 10 |
| 开合跳 | 手脚合拢、同步打开再收回，检查手臂张角与踝间距相对肩宽的比值 | 角度 35、幅度 25、节奏 20、对称 10、步距 10 |
| 平板支撑 | 肩下可见支撑，身体接近水平，检查髋部到肩踝连线的相对偏移 | 角度 50、对齐 30、对称 20 |

- **单张照片**只评价可见姿势，无法评估节奏、运动幅度或支撑时长。仅拍到动态动作起点时会提示重拍。缺失的分项不计入分母，例如只有一侧清晰时不评左右对称性。
- **动态训练**从起点进入目标区并回到起点算一次。进入行程 35% 以后的样本至少要有两个，其中至少一个达到目标区。等待起动、未回位和丢失跟踪的片段不计入均分。到达最深或最高位置的姿势用于评价目标角度，动作幅度按起点区边界到该位置的角度变化计算。稳定性相关分项按时间积分，肩推的肩角看推举顶点。每次完整动作等权。
- **公共数据训练**引入开合跳补充峰值判别和弯举、肩推、俯卧撑的近期动作参考。实时与跟练读取顶层 `form_review`，视频成功时读取 `summary.form_review`。没有输出时隐藏。该提示不计入分数。详见[首轮训练报告](reports/motion-v1/README.md)。
- **深蹲和俯卧撑升级**增加相对位移判定。局部关节短时丢失时仅保留尚能核实的运动轨迹，不补造峰值或回位。请一同部署 `exercise_analyzers.py`、`motion_scoring.py`、`strength_motion.py`、`form_review.py` 及 `models` 下的三份 JSON。详见[真人视频原片与遮挡对照](reports/motion-v2/README.md)。
- **节奏**采用视频时间轴或相机采样时间。当前开合跳每次 0.5 到 2.5 秒、其他动态动作每次 1.2 到 6 秒给满节奏分，超出区间按时长比例降低。超过 15 秒的单次往返或相邻采样间隔超过 1.25 秒会中断当前周期。所有阈值都是本项目的初始判别参数，不能作为个人训练标准。
- **平板支撑**按相邻两帧都有效的时间段累计，评分按有效时间加权。计分条件为姿势分 ≥70、肩踝线倾角 ≤30°、髋部垂距不超过肩踝距离的 8.5%。遮挡、中断和姿势失效期间暂停累计。
- **保存**使用后端 `summary.avg_score` 和 `summary.detailed_scores_avg`，保留两位小数。动态动作按完整周期累计有效时间并四舍五入到整秒，最少 1 秒。平板支撑保存有效整秒。没有完整往返或有效支撑不足 1 秒时不保存。原始视频长度见 `video_duration_seconds`。旧记录保持原值。

## 安装依赖

按[后端本地启动指南](SETUP_GUIDE.md)安装 64 位 Python 3.12 依赖并初始化 MySQL。

## 使用方法

### 1. 运行演示程序

```bash
python demo_enhanced.py
```

选择运动类型(1-深蹲, 2-俯卧撑, 3-平板支撑)

### 2. 启动API服务器

```bash
python api_server.py
```

本地默认监听 `http://127.0.0.1:8001`。Windows 安装使用启动指南中的 `start_server.bat`。输入账号密码登录后，训练接口需要 `Authorization: Bearer <token>`。

### 3. API接口

#### POST /analyze_frame
上传单帧图像进行分析

**参数:**
- exercise_type: 所选动作的英文标识，见 `EXERCISE_INFO`
- frame: 图像文件

**返回:**
```json
{
  "count": 0,
  "summary": null,
  "feedback": "动作标准！",
  "score": 92.5,
  "stage": "up",
  "processed_image": "base64编码图像",
  "angles": {
    "left_knee": 95.2,
    "right_knee": 94.8
  }
}
```

#### WebSocket /ws/analyze/{session_id}/{exercise_type}
连接时传入同一个 Bearer 令牌。帧消息支持 JPEG、RGBA 和 I420 的 Base64。原始像素需提供 `encoding`、`width` 和 `height`。收到 `supports_i420: true` 后可使用 `encoding: "i420"`，宽高均为 64 至 480 的偶数，按 Y、U、V 平面排列，不含跟练帧头。I420 要求采样时间严格递增。

新小程序发送自开始采集以来的 `capture_ms` 相对时间，服务端原样回传。旧客户端缺少该字段时使用服务端单调时钟。`capture_quality` 说明所需关节的可见性，`summary` 代表截至该时刻已完成的成绩，未达到计分条件时为 `null`。平板支撑中的 `hold_time` 和 `summary.final_count` 均为有效整秒。手动结束后最多等待 1.2 秒收齐已发出的两帧。[动作捕捉及合成测试](../VersionSportMiniProgram/docs/ai-follow.md)

#### 饮食汇总

`GET /energy/day` 和 `GET /energy/week` 使用登录会话确定账号，均接受北京时间的 `date` 参数，默认今天。周汇总含截止日，补齐缺失日期，未记录的摄入值为空。首次升级在启动时对旧表补列，需 `ALTER` 权限。[字段、幂等与兼容规则](../VersionSportMiniProgram/README.md#接口约定)

## 评分测试与适用范围

在已安装项目依赖和测试依赖 `httpx` 的 Python 3.12 隔离环境中进入本目录执行以下命令。测试副本不放入生产配置。

```powershell
python -B -X utf8 -m unittest test_motion_scoring test_scoring_pipeline test_capture_accuracy test_follow_stream test_follow_scores test_workout_records test_coach test_energy test_energy_meals test_wechat_login
```

评分测试用构造的关节轨迹检验七种动作的计数、时长、遮挡、比例与镜像变化、末帧回位和分项分数的一致性。它们不衡量真人识别准确率。单目相机的角度、遮挡、光照和帧率都会影响估计，相似姿势（如高平板与俯卧撑起点）可能难以区分。

正式评估时，可用经授权的真人样本，分别标注完成次数、支撑时段和教练分数。按参与者分开调参集和验证集，逐动作报告计数绝对误差、时长误差、拒评比例以及与教练评分的差异。保留未识别和半程样本，避免只统计已评分片段。

## 扩展开发

### 添加新运动
1. 在exercise_analyzers.py中创建新的分析器类
2. 继承基础功能并实现特定运动逻辑
3. 在api_server.py中注册新运动类型

### 自定义评分标准
在 `motion_scoring.py` 调整 `WEIGHTS`、`CYCLES` 或节奏参数。各动作的关节选择与姿势判断位于 `exercise_analyzers.py`。修改后重跑评分测试。

## 项目文档

完整项目设计文档请参考项目架构书.docx

## 技术栈

- **计算机视觉**: OpenCV, MediaPipe
- **数值计算**: NumPy
- **Web框架**: FastAPI
- **实时通信**: WebSocket

## 作者

VersionSport项目组

## 许可证

MIT License
