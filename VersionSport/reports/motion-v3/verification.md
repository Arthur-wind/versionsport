# 验证记录与复现

本机日期 2026-12-21。提交 `1f4b86b4d4f74cc0f4968fe60d0fa754b8943eaf` 的初始工作区中两个目标项目无本地差异。旧版回放使用该提交与改前副本，新版使用当前工作区。改动未提交。版本文件校验见[运行清单](checksums.json)。计次模型沿用原版本。

## 1　真实运行记录

| 步骤 | 结果 | 失败和处置 |
| --- | --- | --- |
| 初始隔离副本，命令 A | 69 项通过 | 最初两次隔离设置误拦 Windows asyncio 内部 socketpair，各 9 项报错。将例外限定在标准库的回环 socketpair 后通过。测试副本无生产配置 |
| 新增跨入口测试在旧版 | 13 个测试方法中有 22 处断言或子测试失败 | 包含缺少新协议、重复或倒序 RGBA、变帧率计分差、借用定位起势、断尾。原始故障例见下文 |
| 新增保存测试的首版在旧版 | 3 个测试方法，3 处失败含子测试 | 需复核和不可判的结果均会写入，未确认的实时分数被接受 |
| 新增页面测试的首版在旧版 | 56 项旧断言通过，8 项新增失败 | 偏移 400 ms、低质量仍显示 99 分、断线后仍可保存等。后续另复现迟到就位信号可起计和组均分预览过早舍入 |
| 新版命令 A | **69/69 通过** | 8 个用户指定模块全量运行 |
| 新版命令 B | **71/71 通过** | 含跨入口 13、结果质量与记录 7，另有 51 项相关回归。首次 1 项报错，原因是隔离副本缺少测试读取的 schema.sql。仅复制静态建表说明，完整重跑通过，无数据库初始化 |
| 新版命令 C | **247/247 通过** | 234 项原用例和 13 项新用例，跳过 0、取消 0。原测试未删减 |
| 新版轨迹回放 | 开发 18、公开 68、手机 78 行 | 两次计算的三份 CSV 哈希逐份相同。68 行公开次数、匹配和 78 行手机次数与冻结 v2 逐行一致 |
| 真人三入口与首帧实验 | 两版各 36 段，对照 17 段，补测 6 段 | 详见[运行日志](video-run.md)，另附下方平板验证 |
| 真人平板 | 1 段，两版各原生和对齐工作窗口 | 首次隔离副本漏拷小程序 app.js，编码器退出导致两次失败。补齐启动文件后均通过，已释放临时文件及处理异常关闭路径 |

A、B 共 140 项。附加回归的能源错误码 1142 和 1062 是内存故障测试的模拟日志。测试依赖发出 Starlette TestClient 的 httpx 弃用提示，未变更项目依赖。未运行会访问真实相机、外部账号、生产数据库的演示和系统脚本。

### 基线故障的可复现输入

- 深蹲关节角 170、130、90、125、170，标称 4 fps，PTS 毫秒 0、150、400、600、800。旧上传按 1.0 秒评分，另两路按 0.8 秒评分。平板 9 帧、标称 4 fps、真实末帧 1600 ms，旧上传多给了一个整秒。
- 只在跟练定位阶段有 170° 起势，工作帧从 130° 开始。旧跟练签发了 1 次 90.13 分，新版无完整周期。另有末帧在途、浅幅停留、单帧越线、关节遮挡、低帧率快速开合跳、画面大小改变、无时钟、截断和重复结束测试。
- 回归仅在输入边界替换容器、关节和账号会话。上传、两条 WebSocket 处理器、计分、质量和签发执行真实代码。签发与保存另用内存 SQLite 检查身份、动作、会话、数值、有效期、正常关闭和重试去重。页面自动化使用 Node 的微信 API 替身，未连接真实微信。

## 2　复现命令

以下从项目根目录运行，前置为本机已有 Python 3.12.16 隔离虚拟环境及离线数据。使用全新临时副本，路径中的 `$lab` 为只读输入。不要在带生产配置的目录启动 API 生命周期。实际验证时用 Python 审计钩子拒绝非标准库回环 socketpair 的连接，前后端回放另设数据库和外部服务替身。

```powershell
$top = (Get-Location).Path
$py = Join-Path $env:LOCALAPPDATA 'VersionSport/venv/Scripts/python.exe'
$lab = Join-Path $top '.vs-motion-lab'
$temp = Join-Path $env:TEMP ('vs-quality-' + [guid]::NewGuid().ToString('N'))
$backend = Join-Path $temp 'VersionSport'
New-Item -ItemType Directory -Path $backend | Out-Null
Get-ChildItem VersionSport -File -Filter '*.py' | Copy-Item -Destination $backend
Copy-Item -LiteralPath VersionSport/schema.sql -Destination $backend
foreach ($d in 'models','tools') {
    $dest = Join-Path $backend $d
    New-Item -ItemType Directory -Path $dest | Out-Null
    Get-ChildItem "VersionSport/$d" -File | Copy-Item -Destination $dest
}
$env:PYTHONPATH = "$temp;$lab/deps"
$env:OPENBLAS_NUM_THREADS = '1'
$env:OMP_NUM_THREADS = '1'
@'
import sys
def offline(event, args):
    if event == 'socket.connect' and args[1][0] in ('127.0.0.1','::1') and sys._getframe(1).f_code.co_name == '_fallback_socketpair':
        return
    if event in {'socket.connect', 'socket.getaddrinfo'}:
        raise RuntimeError('Offline regression: external access forbidden')
sys.addaudithook(offline)
'@ | Set-Content -Encoding utf8 "$temp/sitecustomize.py"
Push-Location $backend
# A
& $py -B -X utf8 -m unittest test_motion_scoring test_scoring_pipeline test_capture_accuracy test_follow_stream test_follow_scores test_workout_records test_model_capture test_strength_motion
# B
& $py -B -X utf8 -m unittest test_entry_contract test_result_quality test_privacy test_coach test_wechat_login test_body_metrics test_energy test_energy_meals test_slim test_sms_recovery
# 固定检测轨迹，只生成新目录
& $py -B -X utf8 tools/quality_replay.py --lab $lab --out "$temp/results" --development
& $py -B -X utf8 tools/quality_replay.py --lab $lab --out "$temp/results"
Pop-Location
# C
Push-Location VersionSportMiniProgram
npm test
Pop-Location
```

[实际编码回放命令](video.md)另行准备两份仅含授权代码的隔离副本。符号 `$root/before`、`$root/after` 沿用该节。未使用原 v2 脚本的写入命令。新增工具只复用只读样本加载和匹配函数。

## 3　平板扩展

从 [Akai 公开数据集](https://huggingface.co/datasets/Akaispacelabs/Akai_Sports_Video_Captions_v1) 获取 `videos/clip_000181.mp4` 供本地研究评测。首次 curl 连接超时，随后独立下载步骤以匿名 HTTPS 请求成功。视频 2,964,855 字节，1280×720，248 帧，约 23.976 fps。SHA-256 为 `987d382866e5d9140ef9a025c764d4a966cb147da3f7b1c7f08ccb36c7f6c0eb`。仅本机临时读取，未附原片。使用已取得的相同视频放在回放临时目录后执行以下命令，若版本不符会停止。

```powershell
foreach ($v in 'before','after') {
    & $py -B -X utf8 VersionSport/tools/entry_plank.py --app "$root/$v" --version $v --video "$root/plank.mp4" --out "$root/plank-$v.csv"
}
```

三个入口的全程处理时长不同。对齐窗口复用跟练实际第 141 至 246 号源帧，步长为 3。有效 FPS、程序回放速度和真机端到端延迟互不等价。真机数据填写[独立模板](device.csv)。
