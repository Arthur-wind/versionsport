# 三入口真人视频回放

2026-12-21 · 基线 `1f4b86b4d4f74cc0f4968fe60d0fa754b8943eaf` · 新版为本轮工作区隔离副本。两版均从原片解码后重新运行 MediaPipe。逐段结果见[基线](video-before.csv)、[新版](video-after.csv)和[仅改变实时首帧的对照](video-first-i420.csv)。另附[运行日志及版本校验](video-run.md)。

**原生入口未达到逐段相差至多 1 次的目标。** 34 段公开原片中，19 段超过上传时长上限，另有 5 段跟练未开始工作。剩余 10 段中，前后均有 7 段计数极差不超过 1 次。只有 1 段三路都数对，另有 3 段三路都给出 0 次。不能将 7/10 解读成准确率。

## 一、与公开参考的误差

[RepCount A](https://svip-lab.github.io/dataset/RepCount_dataset.html) 使用与[上一轮](../motion-v2/README.md)相同的测试分区和 34 段清单，读取本机镜像的原始视频字节并核对逐段 SHA-256。与上轮统一使用约 7.5 帧/秒缓存的事件召回率评测分开报告。本轮按完整视频公开参考次数评估端到端数量误差，不根据总次数反推逐次漏计或误计。

| 实际入口 | 可评段数 / 原片总数 | 可评片段参考次数 | 检出次数，旧→新 | 每段平均绝对误差，旧→新 | 完全数对，旧→新 |
|---|---:|---:|---:|---:|---:|
| 上传 API | 15 / 34 | 57 | 21 → 21 | 2.40 → 2.40 | 2 → 2 |
| 实时 WebSocket | 34 / 34 | 467 | 257 → 257 | 6.35 → 6.35 | 7 → 7 |
| 跟练 WebSocket | 28 / 34 | 391 | 227 → 229 | 5.93 → 5.86 | 1 → 1 |

- 各入口样本与工作窗口不同。跟练在准备至少 5 秒、稳定就位后的下一张采样帧开始，参考仍为原片总次数，因此其差值也包含业务准备阶段消耗的动作。6 段没有就位，保留在明细中，不能视作有 0 次的完整训练。
- 已处理、但未完成可计次动作时，评测以 0 次计算，未生成的均分留空。超限拒绝和未就位的次数留空。CSV 的 `*_error` 是计数减参考，`spread` 是三路可比时最大次数减最小次数。每段误差等权，无人为剔除零计数或低质量片段。
- 以下均使用后端原始计分，包括不会入账的预览值。新版凭证与上传模拟写入结果均逐段检查，只有可信结果通过。测试没有连接真实数据库。可信表示证据满足规则，无法保证与人工计数一致。

| 新版原生结果 | 可信 | 需复核 | 不可判 | 可信覆盖率（按可评段） | 可信组每段平均绝对误差 | 可信组次数不符 |
|---|---:|---:|---:|---:|---:|---:|
| 上传 | 1 | 4 | 10 | 6.7% | 1 | 1/1 |
| 实时 | 1 | 12 | 21 | 2.9% | 1 | 1/1 |
| 跟练 | 1 | 10 | 17 | 3.6% | 3 | 1/1 |

三路判可信的都是 `stu8_71`。跟练从 6.900 秒开始，计到 1 次，原片参考 4 次。仅有一个可信片段，不能据此证明质量分层能筛出准确成绩。仍需独立、更贴近正常就位使用方式的人工标注验证。

## 二、入口差值与异常

| 公开片段条件 | 可比数 | 极差 ≤ 1 次，旧→新 | 三路皆有正计数时极差 ≤ 1 次，旧→新 | 三路均分极差的平均值，旧→新 |
|---|---:|---:|---:|---:|
| 长度合规的原片，各入口自己采样 | 10 / 15 | 7 → 7 | 2/5 → 2/5 | 4.71 → 2.71 分 |
| 同一工作窗口和相机采样序列 | 10 / 15 | 10 → 10 | 5/5 → 5/5 | 1.10 → 0.46 分 |
| 超限片，离线文件分析补充对照 | 18 / 19 | 10 → 9 | 7/15 → 6/15 | 2.89 → 2.86 分 |

按每段三路均分的最高值减最低值计算分差，仅在三路均有正计数时求平均。原片定位未通过的是 stu4_69、stu8_42、test2315、test2320、train2659。同窗口另按较稀疏的源帧抽样重新定位，stu4_69 有就位、val1257 未就位，其余同前。两组各 10 段可比，但不是相同的 10 段。超限片仅 stu9_52 未就位。

**原生入口超差的全部公开样本**（次数顺序始终为上传 / 实时 / 跟练）

| 片段 | 动作 | 整片参考 | 计数，旧→新 | 跟练首个工作时刻 | 新版三路均分 |
|---|---|---:|---|---:|---|
| stu10_48 | 俯卧撑 | 5 | 3 / 5 / 4 → 3 / 5 / 4 | 5.105 秒 | 87.44 / 90.45 / 89.93 |
| stu8_45 | 俯卧撑 | 11 | 5 / 2 / 1 → 5 / 2 / 1 | 6.875 秒 | 83.28 / 84.37 / 80.00 |
| stu8_71 | 深蹲 | 4 | 3 / 3 / 1 → 3 / 3 / 1 | 6.900 秒 | 53.54 / 55.38 / 57.64 |

19 段超限原片均由实际上传入口拒绝，另调用无时长限制的 `FileAnalyzer` 回放全片。新版这一补充对照的 9 段超差为 stu10_43、stu4_46、stu4_47、stu4_63、stu5_62、stu6_65、stu8_46、stu9_48、stu9_64。最大差出现在 stu4_46，公开参考 45 次，离线文件 / 实时 / 跟练分别为 28 / 38 / 36 次。旧版相同片段为 28 / 38 / 34 次。超限原片的上传栏不可用，离线文件结果单列在 `offline` 行。

## 三、相同工作窗口及首帧对照

对 15 段未超限的公开原片和两段旧手机录像，再用源帧步长 `ceil(fps / 8)` 送入跟练。截取实际就位之后所有工作帧，同一批源 RGBA 画面和相对采集时刻送实时入口，跟练实际 I420 包解码为 BGR 后用 FFV1 无损封装送上传入口，逐帧核实像素无损。文件保留该抽样步长对应的标称帧率，变帧率及毫秒取整可能产生时间差。定位之外，首帧仍遵循原生协议，实时发送原尺寸 RGBA，跟练直接发送缩放后的 I420。

| 新版共同工作段 | 新版原生首帧下三路计数 | 三路均分 | 仅将实时首帧改为 I420 后的三路计数 |
|---|---|---|---|
| stu10_48 | 4 / 5 / 4 | 91.58 / 91.41 / 91.58 | 4 / 4 / 4 |
| stu6_68 | 6 / 6 / 6 | 81.95 / 82.38 / 81.95 | 6 / 6 / 6 |
| stu8_45 | 1 / 1 / 1 | 80.00 / 80.00 / 80.00 | 1 / 1 / 1 |
| stu8_71 | 1 / 1 / 1 | 58.92 / 59.34 / 58.92 | 1 / 1 / 1 |
| train2737 | 1 / 1 / 1 | 79.88 / 78.58 / 79.88 | 1 / 1 / 1 |
| stu4_69、stu7_45、stu9_71、train3899、val1244 | 均 0 / 0 / 0 | 无正计数 | 均 0 / 0 / 0 |

工作窗口只作同证据对照。CSV 的 `window_estimate` 按公开周期两端完整落入源帧区间 `[first, last]` 计算，不是人工复标后的片段真值。边界切断动作时会少算参考周期。stu6_68 的 6 个标注周期边界全部落在 4 至 26，视频 28 秒、30 帧/秒，按帧号解释存在可疑的时间单位问题。保留发布者整片 6 次，不擅自修订边界。上述窗口估算不用于宣称准确度。

首帧独立对照通过现有小程序编码器模拟首帧已获知服务端支持 I420，第一帧回调后恢复原协商流程。上传和跟练沿用同一版本实测结果，仅重跑实时，逐段核对回传帧数未变。共同工作段可比的 10 段原生完全同数 9 段，对照完全同数 10 段，5 段正计数的三路均分均一致。原生全片中，实时相对 15 段公开参考的平均绝对误差却从 2.47 增至 2.53 次。其中 stu10_48 的实时计数从正确的 5 次变成 4 次。首帧编码会影响后续跟踪，但改变首帧不能解决整片漏计。

## 四、旧手机片复核

[Mendeley V3](https://doi.org/10.17632/kgbb3yn47p.3) 的两段历史联通样本均无官方计次，人工参考及误差未验证，未并入上述公开片统计。

| 片段 | 旧报告记录 | 本轮同一基线，按小程序采样 | 新版原生 | 相同工作窗口，旧→新 | 新版同窗口首帧对照 |
|---|---|---|---|---|---|
| subject_002_squat_good_diagonal | 12 / 12 / 7 | 超限 / 8 / 7 | 超限 / 8 / 9 | 9 / 8 / 7 → 9 / 8 / 9 | 9 / 9 / 9 |
| subject_006_push_up_good_front | 10 / 6 / 10 | 10 / 6 / 6 | 10 / 6 / 10 | 10 / 10 / 6 → 10 / 10 / 10 | 10 / 10 / 10 |

深蹲整片超过 30 秒，两版离线全片均为 12 次。历史日志和本次基线不同，旧脚本直接用无时长上限的文件分析器，旧实时固定 270×480 RGBA、每两帧取一帧，旧跟练手工封装 I420，第一次稳定后即可工作。本次使用真实编码、相机限频和准备窗口，两个手机片的跟练均从 6.267 秒工作。主比较始终在同一测试驱动下对照两个版本。

## 五、执行环境、边界与复现

Windows，Python 3.12.16、OpenCV 4.10.0、MediaPipe 0.10.20、NumPy 1.26.4、pylance 15.0.0、Node.js 26.7.0。使用 [Python 回放工具](../../tools/entry_video.py) 和 [Node 相机驱动](../../tools/encode_entry.js)。

- 使用测试运行环境的微信存储、鉴权及摄像头替身。真实执行实时页、`openFollowCamera`、小程序编码器、`analyze_video_file`、`websocket_analyze`、`websocket_follow`、MediaPipe、计分与结算。实际上传使用内存 UploadFile。模拟账户、计划时长 90 秒、数据库写入与外围教练服务，禁用真实数据库与外网，不运行 FastAPI 数据库初始化。
- 原片以原始字节上传。相机输入按原片等比缩至长边至多 480 像素。由源 PTS 驱动虚拟采集回调，无有效 PTS 时使用帧号和源帧率。每帧立即应答。未模拟网络拥塞、实际微信时延、完整课程页自动暂停和用户恢复。单段持续传输，不把非真机回放当作真机成绩。
- 新版在真实驱动输出上检查实时首帧 `settle_v1` 与跟练定位阶段的控制文本，存在工作帧时要求收到 `final_result`。未进入工作的跟练不要求签发或结算。CSV 的 `*_eligible` 是后端准许模拟写入或发放凭证的标志，`*_frames` 对上传为识别到姿态的帧数，对两路相机为收到反馈的工作帧数。空白表示未取得或不适用。
- 初次探测由 Windows 异步事件循环内部的本机套接字和一条未识别的“看不清”返回文案中断，首帧对照也曾遇到重复结果字段。修正隔离替身和回放脚本后全部重跑成功。全量两版各 36 段、73 行，首帧对照 17 段、35 行。随后合入时长字段、延迟观测与半周期常量整理后，再复测两个手机片和 stu10_48、stu8_42、stu8_71、stu9_64，13 行逐字段相同。

从项目根目录使用新建的临时目录，`before` 取指定提交，`after` 取待测工作区。两份副本仅含后端 Python 和模型文件、小程序 app.js、core、utils、services、tests/helpers、pages/realtime 下的 JavaScript。不得带入 .env、私有配置或上传目录。下列 PowerShell 命令说明合并分批回放和收集步骤的等效复现方式。使用现有隔离 Python 环境与本地只读数据目录。

```powershell
$py = Join-Path $env:LOCALAPPDATA 'VersionSport/venv/Scripts/python.exe'
$lab = (Resolve-Path '.vs-motion-lab').Path
$env:PYTHONPATH = "$lab/deps;$lab/motion-v2/repcount/deps"
$env:OMP_NUM_THREADS = '1'
$env:OPENBLAS_NUM_THREADS = '1'
$root = Join-Path $env:TEMP ('vs-video-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path "$root/before" | Out-Null
git archive --format=tar 1f4b86b -o "$root/base.tar" -- 'VersionSport/*.py' 'VersionSport/models' 'VersionSportMiniProgram/app.js' 'VersionSportMiniProgram/tests/helpers/*.js' 'VersionSportMiniProgram/core/*.js' 'VersionSportMiniProgram/pages/realtime/*.js' 'VersionSportMiniProgram/utils/*.js' 'VersionSportMiniProgram/services/*.js'
tar -xf "$root/base.tar" -C "$root/before"
foreach ($path in 'VersionSport','VersionSport/models','VersionSportMiniProgram','VersionSportMiniProgram/tests/helpers','VersionSportMiniProgram/core','VersionSportMiniProgram/pages/realtime','VersionSportMiniProgram/utils','VersionSportMiniProgram/services') {
    $dest = Join-Path "$root/after" $path
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    $filter = if ($path -eq 'VersionSport') {'*.py'} elseif ($path -eq 'VersionSport/models') {'*.json'} else {'*.js'}
    Get-ChildItem -LiteralPath $path -Filter $filter -File | Copy-Item -Destination $dest
}
$tool = 'VersionSport/tools/entry_video.py'
& $py -B -X utf8 $tool --app "$root/before" --lab $lab --out "$root/before-data" --version before --workers 6
& $py -B -X utf8 $tool --app "$root/after" --lab $lab --out "$root/after-data" --version after --workers 4
$cases = Import-Csv "$root/after-data/video-after.csv" | Where-Object mode -eq work | Select-Object -ExpandProperty id
& $py -B -X utf8 $tool --app "$root/after" --lab $lab --out "$root/control-data" --version after --workers 3 --first-i420 "$root/after-data" --ids $cases
& $py -B -X utf8 $tool --app "$root/after" --lab $lab --out "$root/control-data" --version after --first-i420 "$root/after-data" --ids $cases --collect
```

最后的对照文件默认也叫 `video-after.csv`，取自单独的 `control-data` 目录，本报告将其命名为 `video-first-i420.csv`。
