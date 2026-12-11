# 数据库结构检查报告

检查时间：2026-03-08 20:27
数据库：`versionsport_db`
连接配置：`localhost / root / root`

## 检查结论

真实 MySQL 表结构与 `database.sql` 基本一致，可以正常对应当前后端代码。

## 一致项

- 数据库字符集为 `utf8mb4`，排序规则为 `utf8mb4_unicode_ci`
- 表 `users`、`exercise_records`、`exercise_images` 均存在
- `users.avatar_url` 字段已存在
- `exercise_records` 的外键和索引存在
- `exercise_images` 的索引存在

## 差异项

### 1. `exercise_images` 初始化数据不一致

`database.sql` 中写的是 7 条动作示例图数据：
- squat
- pushup
- plank
- lunge
- jumping_jack
- shoulder_press
- bicep_curl

真实数据库中目前只有 3 条：
- squat -> `images/squat.jpg`
- pushup -> `images/pushup.jpg`
- plank -> `images/plank.jpg`

并且真实库中的图片后缀是 `.jpg`，`database.sql` 中是 `.png`。

### 2. 真实数据库包含运行中产生的数据

当前真实库行数：
- `users`: 1
- `exercise_records`: 21
- `exercise_images`: 3

而 `database.sql` 更像是项目初始化脚本，不包含这些最新业务数据。

### 3. `SHOW CREATE TABLE` 与脚本文本存在轻微表达差异

例如时间字段在真实库中表现为：
- `timestamp NULL DEFAULT CURRENT_TIMESTAMP`

而 `database.sql` 中写成：
- `TIMESTAMP DEFAULT CURRENT_TIMESTAMP`

这类差异属于 MySQL 实际建表后的标准化输出，不影响当前结构兼容性。

## 最新导出文件

已基于真实数据库导出完整 SQL：

- `E:\python项目文件\VersionSport\database_export_latest.sql`

该文件包含当前真实数据库的最新结构和数据。