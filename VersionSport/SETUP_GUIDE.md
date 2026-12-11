# 运动识别小程序系统设置指南

## 系统概述

本项目是一个完整的运动识别小程序系统，包含后端API服务器、数据库、前端小程序和运动分析功能。

## 系统架构

### 1. 后端服务器 (FastAPI)
- **文件位置**: `E:\python项目文件\VersionSport\api_server.py`
- **运行端口**: 8000
- **主要功能**: 
  - 运动图片/视频分析
  - 数据库管理
  - API接口服务

### 2. 小程序前端
- **文件位置**: `E:\python项目文件\VersionSportMiniProgram`
- **配置文件**: `utils/config.js`
- **主要功能**:
  - 用户界面
  - 文件上传
  - 结果展示

### 3. 数据库 (MySQL)
- **数据库名**: `versionsport_db`
- **表结构**:
  - `users`: 用户表
  - `exercise_records`: 运动记录表
  - `exercise_images`: 运动图片表

### 4. 核心分析模块
- **文件位置**: `E:\python项目文件\VersionSport\file_analyzer.py`
- **支持运动**: 深蹲(squat)、俯卧撑(pushup)、平板支撑(plank)

## 系统配置

### 1. 数据库配置
```sql
-- 创建数据库
CREATE DATABASE IF NOT EXISTS versionsport_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE versionsport_db;

-- 创建默认用户
INSERT INTO users (username, password, email) VALUES ('default_user', '8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92', 'default@example.com');
```

### 2. 服务器配置
- 端口: 8000
- 支持的运动类型: squat, pushup, plank
- 文件大小限制: 图片5MB，视频50MB
- 文件格式限制: 图片(jpg/jpeg/png)，视频(mp4/mov/avi/mkv)

### 3. 小程序配置
```javascript
// utils/config.js
const config = {
  API_BASE: 'http://127.0.0.1:8000',
  WS_BASE: 'ws://127.0.0.1:8000',
  uploadTimeout: 60000,
  requestTimeout: 30000,
  imageQuality: 0.8
}
```

## 启动步骤

### 1. 启动后端服务器
```bash
cd E:\python项目文件\VersionSport
python api_server.py
```

### 2. 验证服务器运行
```bash
curl http://127.0.0.1:8000/health
```

### 3. 启动小程序
- 使用微信开发者工具打开 `E:\python项目文件\VersionSportMiniProgram`
- 确保API配置正确

## API接口说明

### 1. 健康检查
```
GET /health
```
响应示例:
```json
{
  "status": "healthy",
  "active_sessions": 0,
  "supported_exercises": ["squat", "pushup", "plank"]
}
```

### 2. 图片分析
```
POST /analyze_image?exercise_type=squat
Content-Type: multipart/form-data
```
参数:
- `image`: 图片文件 (jpg/jpeg/png, 最大5MB)
- `exercise_type`: 运动类型 (squat/pushup/plank)

### 3. 视频分析
```
POST /analyze_video?exercise_type=squat
Content-Type: multipart/form-data
```
参数:
- `video`: 视频文件 (mp4/mov/avi/mkv, 最大50MB)
- `exercise_type`: 运动类型 (squat/pushup/plank)

### 4. 运动信息
```
GET /exercise_info
```
响应示例:
```json
{
  "exercises": {
    "squat": {
      "name": "深蹲",
      "description": "锻炼腿部和臀部肌肉",
      "key_points": ["膝盖角度", "臀部角度", "身体对称性"],
      "target_angles": {"knee": 90, "hip": 100}
    }
  }
}
```

## 运动分析功能

### 1. 支持的运动类型
- **深蹲 (squat)**: 分析膝盖角度、臀部角度、身体对称性
- **俯卧撑 (pushup)**: 分析肘部角度、身体对称性
- **平板支撑 (plank)**: 分析身体直线度、臀部位置

### 2. 分析结果
- **得分**: 0-100分
- **反馈**: 实时动作反馈
- **计数**: 动作次数统计
- **阶段**: 动作阶段识别
- **角度分析**: 关键部位角度数据

### 3. 评分标准
- **优秀 (90+)**: 绿色
- **良好 (75-89)**: 橙色
- **合格 (60-74)**: 黄色
- **需改进 (0-59)**: 红色

## 文件验证

### 1. 图片验证
- 格式: jpg/jpeg/png
- 大小: 最大5MB
- 类型: 必须为图片类型

### 2. 视频验证
- 格式: mp4/mov/avi/mkv
- 大小: 最大50MB
- 类型: 必须为视频类型

### 3. 错误处理
- 文件格式错误: 返回422状态码
- 文件过大: 返回422状态码
- 文件类型不支持: 返回422状态码

## 数据库管理

### 1. 运动记录存储
- 每次分析结果自动保存到数据库
- 包含用户ID、运动类型、得分、次数、反馈等信息
- 支持历史记录查询

### 2. 用户管理
- 支持多用户系统
- 默认用户: default_user (ID: 1，示例登录密码为 123456；数据库中建议存 SHA-256 哈希值)

## 测试验证

### 1. 系统测试
```bash
cd E:\python项目文件\VersionSport
python test_system.py
```

### 2. 测试项目
- 服务器健康检查
- 运动信息接口
- 图片分析功能
- 视频分析功能
- 文件验证功能
- 数据库集成

## 故障排除

### 1. 服务器启动失败
- 检查端口是否被占用
- 确认数据库连接正常
- 检查依赖包是否安装

### 2. 文件上传失败
- 检查文件格式和大小
- 确认网络连接正常
- 检查服务器存储空间

### 3. 分析结果异常
- 检查输入图片/视频质量
- 确认运动类型选择正确
- 查看服务器日志

## 性能优化

### 1. 服务器优化
- 使用连接池管理数据库连接
- 实现文件大小限制
- 添加缓存机制

### 2. 前端优化
- 图片压缩上传
- 异步处理请求
- 本地数据缓存

## 安全考虑

### 1. 数据安全
- 数据库连接加密
- 用户密码加密存储
- 敏感信息保护

### 2. 文件安全
- 文件类型验证
- 文件大小限制
- 恶意文件检测

## 开发建议

### 1. 扩展功能
- 添加更多运动类型
- 实现用户认证系统
- 添加社交功能

### 2. 性能提升
- 使用GPU加速分析
- 实现分布式处理
- 优化算法效率

### 3. 用户体验
- 添加实时指导
- 实现进度跟踪
- 提供个性化建议

## 技术支持

如遇技术问题，请检查：
1. 系统日志
2. 数据库连接
3. 网络连接
4. 依赖包版本

---

**注意**: 本系统需要Python 3.7+、MySQL 5.7+和微信开发者环境的支持。