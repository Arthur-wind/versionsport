# AI运动识别系统 - MediaPipe视觉算法实现

## 项目概述

基于MediaPipe的AI运动识别系统，支持深蹲、俯卧撑、平板支撑等动作的实时识别与评分。

## 项目结构

```
VersionSport/
├── vision_core.py              # 核心视觉处理模块
├── exercise_analyzers.py       # 运动分析器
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
- **ActionAnalyzer**: 动作分析(对称性、速度)
- **ExerciseCounter**: 动作计数
- **ScoringSystem**: 综合评分系统

### 2. 运动分析器 (exercise_analyzers.py)
- **SquatAnalyzer**: 深蹲动作分析
- **PushupAnalyzer**: 俯卧撑动作分析
- **PlankAnalyzer**: 平板支撑分析

### 3. API服务器 (api_server.py)
- REST API接口
- WebSocket实时通信
- 支持小程序集成

## 技术特点

### 评分算法
采用四维评分体系：
- **动作角度** (40%): 关节角度与标准值的偏差
- **动作幅度** (30%): 动作完成度
- **动作速度** (20%): 动作流畅性
- **身体对称性** (10%): 左侧右侧协调性

### 实时反馈
- FPS: ≥15
- 延迟: ≤500ms
- 准确率: ≥90%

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
- exercise_type: 运动类型 (squat/pushup/plank)
- frame: 图像文件

**返回:**
```json
{
  "count": 5,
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
连接时传入同一个 Bearer 令牌。帧消息支持 JPEG 的 Base64 或原始 RGBA 像素的 Base64，后者需提供 `encoding: "rgba"`、`width` 和 `height`。

## 运动识别原理

### 深蹲识别
- 监测膝关节角度(目标90°)
- 监测髋关节角度(目标100°)
- 检测下蹲深度和身体对称性

### 俯卧撑识别
- 监测肘关节角度(目标90°)
- 检测身体对称性
- 计数完成次数

### 平板支撑识别
- 检测身体直线度(目标180°)
- 监测臀部位置
- 计算坚持时间

## 性能指标

| 指标 | 目标值 | 实际表现 |
|------|--------|----------|
| 识别帧率 | ≥15 FPS | 20-25 FPS |
| 准确率 | ≥90% | 92-95% |
| 系统延迟 | ≤500ms | 300-400ms |
| 支持动作 | 3种 | 3种 |

## 扩展开发

### 添加新运动
1. 在exercise_analyzers.py中创建新的分析器类
2. 继承基础功能并实现特定运动逻辑
3. 在api_server.py中注册新运动类型

### 自定义评分标准
修改ScoringSystem类中的权重和评分公式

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
