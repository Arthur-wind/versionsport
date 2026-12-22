# 三入口真人原片回放 · v4 候选版

本表对应 2026-12-22 冻结的 v4 候选版。后续新增的俯卧撑支点位移保护未包含在本次全量回放，结果不得视为最终版实测。对照取自 [v3 全量回放](../../motion-v3/video-after.csv)，其中 3 段本轮从原片重跑，[6 行抽查结果](v3-recheck.csv)逐字段相同。候选版重跑全部 34 段公开片及 2 段手机片，输出 [73 行原始结果](video-v4.csv)。两版均使用含最终确认的协议，工具参数和 CSV 的 `version` 列均为 `after`。

[分层与配对统计](summary.json) · [输入文件校验](checksums.json) · [变更行对照](changed.csv)

## 公开原片计次

RepCount A 整段标注共 467 次。各段等权，平均绝对误差以次数计。原生跟练须先定位，整片误差也包含就位前的动作。下表保留零计及无法入账的预览，未开始工作和上传超限不按零计。

| 入口 | 可评段 v3 → v4 | 总计次 v3 → v4 | 平均绝对误差 v3 → v4 | 完全数对 v3 → v4 | 整段计零 v3 → v4 | 同片误差改善 / 持平 / 变差 |
|---|---:|---:|---:|---:|---:|---:|
| 上传 | 15 → 15 | 21 → 21 | 2.40 → 2.40 | 2 → 2 | 8 → 8 | 0 / 15 / 0 |
| 实时 | 34 → 34 | 257 → 260 | 6.35 → 6.32 | 7 → 6 | 12 → 12 | 1 / 32 / 1 |
| 跟练 | 28 → 28 | 229 → 232 | 5.86 → 5.75 | 1 → 1 | 8 → 8 | 2 / 26 / 0 |

同片误差比较只用两版均可评的片段。上传 30 秒限制使 19 段无法全片上传。工作段起点可能随版本变化，见逐段表 `follow_work_ms`。

| 原生入口 | 可信段 v3 → v4 | v4 需复核 / 不可判 | v4 可信段计次不符 | v4 可信段平均绝对误差 |
|---|---:|---:|---:|---:|
| 上传 | 1 → 1 | 4 / 10 | 1/1 | 1.00 |
| 实时 | 1 → 2 | 11 / 21 | 2/2 | 1.00 |
| 跟练 | 1 → 2 | 10 / 16 | 2/2 | 2.00 |

真实计分与结算规则在模拟账号下执行。可写入或签发凭证的结果须达到可信层，可信层样本过少，不能据此承诺准确度。

## 三路差异

| 公开片条件 | 三路可比 v3 → v4 | 极差 ≤1 次 v3 → v4 | 全为零 v3 → v4 | 三路均为正且极差 ≤1 次 / 均为正 v3 → v4 |
|---|---:|---:|---:|---:|
| 原生 | 10 → 10 | 7 → 7 | 3 → 3 | 2/5 → 2/5 |
| 各版内部对齐工作段 | 10 → 10 | 10 → 10 | 5 → 5 | 5/5 → 5/5 |
| 超限原片改用不限时文件分析 | 18 → 18 | 9 → 10 | 3 → 3 | 6/15 → 7/15 |

原生入口全部数对从 1/10 到 1/10。工作段对照仅比较入口差异，`window_estimate` 按完整落入窗口的公开周期估计，不能视作人工复核的该段真值。三路全部漏掉也会得到零极差。

下表列出原生计次或质量分层发生变化、或新版三路极差超过 1 次的公开片。三列顺序为上传、实时、跟练。

| 片段 | 参考 | v3 | v4 |
|---|---:|---|---|
| stu9_64 | 14 | 超限 / 14 / 12 | 超限 / 15 / 13 |
| stu10_48 | 5 | 3 / 5 / 4 | 3 / 5 / 4 |
| stu8_71 | 4 | 3 / 3 / 1 | 3 / 3 / 1 |
| stu8_45 | 11 | 5 / 2 / 1 | 5 / 2 / 1 |
| stu4_47 | 37 | 超限 / 33 / 30 | 超限 / 35 / 32 |

同一原片在两版中的实际跟练起点可变化。以下为起点变动的公开片子集，时间为首个工作帧采集毫秒。工作段对齐限定在版本内部，跨版本未裁成完全相同的起止。

| 片段 | 条件 | 首个工作帧毫秒 v3 → v4 | 跟练计数 v3 → v4 |
|---|---|---:|---:|
| stu5_62 | 原生 | 6000 → 5900 | 28 → 28 |
| stu8_71 | 原生 | 6900 → 6800 | 1 → 1 |
| stu8_71 | 工作段 | 7067 → 6933 | 1 → 1 |
| stu9_71 | 原生 | 6645 → 6520 | 0 → 0 |
| stu9_71 | 工作段 | 6645 → 6520 | 0 → 0 |
| stu6_42 | 原生 | 6300 → 6200 | 7 → 7 |

五段原生三路均为正计数的公开片，三路均分极差的平均值从 2.71 分升到 2.80 分。同窗口内五段正计数片的均分极差均值从 0.46 分升到 0.49 分。分值一致性未提高，缺少人工动作质量标准，无法用其评价分数准确性。

## 历史手机片

两段均为历史联通样本，没有人工次数参考，单列且不计入公开片指标。顺序为上传、实时、跟练。

| 片段与条件 | v3 | v4 |
|---|---|---|
| subject_002_squat_good_diagonal · 原生 | 超限 / 8 / 9 | 超限 / 10 / 9 |
| subject_002_squat_good_diagonal · 不限时文件 | 12 / 8 / 9 | 12 / 10 / 9 |
| subject_002_squat_good_diagonal · 工作段 | 9 / 8 / 9 | 9 / 9 / 9 |
| subject_006_push_up_good_front · 原生 | 10 / 6 / 10 | 10 / 6 / 10 |
| subject_006_push_up_good_front · 工作段 | 10 / 10 / 10 | 10 / 10 / 10 |

## 复核与边界

复用 [v3 回放实现与口径](../../motion-v3/video.md)，从镜像读取原片，逐段核对 RepCount 视频散列，重新解码并运行 MediaPipe。调用真实小程序编码、上传处理和两条内存 WebSocket 处理路径。跟练驱动连续发送一组，模拟定位与开始，未跑完整课程页。虚拟采集时钟、立即应答，未使用真实数据库、微信、网络或相机，全量回放未测可选试做流程、真机时延及评分准确度。

两份快照之间变化的受检源文件为 `VersionSport/exercise_analyzers.py`、`VersionSport/motion_scoring.py`、`VersionSport/strength_motion.py`、`VersionSportMiniProgram/pages/realtime/realtime.js`、`VersionSportMiniProgram/utils/follow-capture.js`、`VersionSportMiniProgram/utils/motion-calibration.js`、`VersionSportMiniProgram/utils/privacy.js`。

冻结快照后工作区还更新了 `VersionSport/exercise_analyzers.py`、`VersionSportMiniProgram/pages/realtime/realtime.js`、`VersionSportMiniProgram/utils/follow-capture.js`、`VersionSportMiniProgram/utils/motion-calibration.js`。完整回放只对应校验清单中的快照。

完整候选版回放从 2026/12/22 16:54:10 到 2026/12/22 17:07:47，退出码 0。[逐段执行记录](runs.txt)。

沿用 v3 文档的隔离副本方法与依赖，另在隔离根安装拒绝外联的审计钩子。下列 $v3 和 $v4 分别指两轮代码副本，$work 指全新临时工作目录。

```powershell
$cases = "subject_006_push_up_good_front", "stu8_71", "stu9_64"
& $py -B -X utf8 $tool --app $v3 --lab $lab --out "$work/v3-data" --version after --workers 3 --ids $cases
& $py -B -X utf8 $tool --app $v3 --lab $lab --out "$work/v3-data" --version after --ids $cases --collect
& $py -B -X utf8 $tool --app $v4 --lab $lab --out "$work/v4-data" --version after --workers 4
```

## 补充验证

另用更新后的小程序前端配合同一冻结后端重跑深蹲 stu8_71、俯卧撑 stu10_48。[原生和同窗口 4 行复测](v4-recheck.csv)与全量对应行逐字段相同。抽查仅覆盖所列样本。

候选后端另使用[试做校准脚本与实测记录](trial.md)。校验文件分别保存全量、前端抽查及试做脚本所用版本。

```powershell
$cases = "stu8_71", "stu10_48"
& $py -B -X utf8 $tool --app $latest --lab $lab --out "$work/latest-data" --version after --workers 2 --ids $cases
& $py -B -X utf8 $tool --app $latest --lab $lab --out "$work/latest-data" --version after --ids $cases --collect
```
