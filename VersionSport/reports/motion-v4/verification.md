# 版本、复现和回归

本轮从带有 v3 未提交修改的工作区开始。先将前后端代码和模型复制到临时目录，排除生产环境配置、真实账号、数据库文件和上传数据。原始 [v3 校验清单](../motion-v3/checksums.json) 的 56 项在开始时一致。所有回放只读取既有离线样本，未下载或重新训练模型。

## 版本留存

- [文件清单](audit/files.json) 记录 15 个既有文件的修改前后 SHA-256 和 7 个新增的代码、模板、测试及说明文件。清单不含报告目录本身。[修改前备份](audit/pre-v4.zip) 只含这 15 个文件，已核对归档完整性和每个条目的校验值。复现旧版本时在另一份副本中按相对路径还原，保留新增的离线评测脚本。不要覆盖当前工作区。
- [候选逐段结果](audit/candidate-paired.csv) 是补充俯卧撑支点保护之前的输出。[最终逐段结果](paired.csv) 才对应交付代码。`abs_error_reduction` 为旧版绝对误差减新版绝对误差，正数表示改善。手机和开发样本无逐次标注，匹配数留空。
- 原片三入口使用单独的回放工具。见[版本和复现说明](entries/reproduce.md)。试做、正式实时分析和跟练在独立连接中运行。真实设备、服务器和网络尚未验证。

## 实际检查

| 项目 | 结果 |
|---|---|
| [后端单元与协议测试](audit/python.txt) | 157 项全部通过，含 9 项新计次边界与三入口用例、8 项诊断工具用例 |
| [小程序回归](audit/node.txt) | 255 项全部通过，跳过 0 项、取消 0 项 |
| v3 基线复跑 | 开发、公开、手机质量 CSV 分别与历史版本字节一致 |
| v4 固定轨迹 | 开发 18 组，公开 34 对，手机 39 对，共 164 行。重复计算公开、手机逐段结果，文件哈希分别一致 |
| v4 逐次报告 | 原片和遮挡共 68 段、964 行事件，逐段核对标注数、预测数、命中数、质量分层。两次生成的 HTML、JSON、CSV 三份文件各自哈希一致 |
| 独立骨架和负例 | 未见参与者 30 组绝对误差合计 47 → 42 次。134 项错选动作两版均计 0 次。开合跳、弯举共 25 组原片和 25 组遮挡对照逐行不变 |
| 本地浏览器 | Chrome 打开正式诊断页，核对筛选、时间轴和计数。使用项目已有 WXML 转换器、Vue 和相机占位，在 320×568 和 390×844 检查实时页、试做中、完成返回及跟练准备页，无水平溢出。此项为布局预览，未在微信原生环境渲染 |

脚本使用 Python 3.12.16、Node.js 26.7.0。测试日志中的 1142 和 1062 来自饮食模块的故障注入。Starlette 依赖发出弃用提示。未运行调用真实相机或外部账号的系统测试。测试输出中本机应用目录已替换为占位符。

## 复现命令

按 [v3 的隔离方法](../motion-v3/verification.md) 建立新的临时副本并配置同一禁网钩子。后端包含 `*.py`、`schema.sql`、`models` 和 `tools` 下的代码和 HTML 模板。小程序复制运行代码、样式、图标、测试、`package.json`、`project.config.json` 和页面注册文件。不要包含 `.env`、上传目录或微信私有配置。令 `$app` 指向含两个子项目的临时副本，`$lab` 指向只读数据目录，`$out` 为新的输出目录，`$py` 为虚拟环境的 Python。

```powershell
Push-Location "$app/VersionSport"
& $py -B -X utf8 -m unittest -v test_motion_scoring test_scoring_pipeline test_capture_accuracy test_follow_stream test_follow_scores test_workout_records test_model_capture test_strength_motion test_entry_contract test_result_quality test_privacy test_coach test_wechat_login test_body_metrics test_energy test_energy_meals test_slim test_sms_recovery test_motion_v4 test_motion_diagnose
& $py -B -X utf8 tools/quality_replay.py --lab $lab --out "$out/results" --development
& $py -B -X utf8 tools/quality_replay.py --lab $lab --out "$out/results"
& $py -B -X utf8 tools/check_motion_controls.py --lab $lab --out "$out/controls.csv"
& $py -B -X utf8 tools/motion_diagnose.py --lab $lab --out "$out/diagnosis" --masked
Pop-Location
Push-Location "$app/VersionSportMiniProgram"
npm.cmd test
Pop-Location
```

如需重新评测旧版，在还原旧代码的隔离副本用相同数据、不同输出目录执行两条 `quality_replay.py` 命令和 `check_motion_controls.py`。新增测试仅针对 v4。单段本地评测与标注格式见[工具说明](diagnostics.md)。
