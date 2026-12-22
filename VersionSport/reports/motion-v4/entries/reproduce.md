# 复现原片回放

本目录只包含代码、汇总、逐片测量和哈希。请在具备本地离线数据的电脑上运行。原片和私有配置均不随报告提供。

## 准备版本

- 使用 [v3 依赖和视频驱动方式](../../motion-v3/video.md)，Python 3.12.16、MediaPipe 0.10.20、OpenCV 4.10.0、NumPy 1.26.4 和 Node.js 26.7.0。使用本机原有的镜像读取依赖和数据，不下载新文件。
- 以下 `$release` 是无生产配置的修复版独立目录，只含后端所需 Python、models、tools/entry_video.py、tools/encode_entry.js 及小程序所需 JS。必须保留项目目录名，不能含 .env、项目私有配置、数据库或上传目录。用 [修复版校验表](release-checksums.json) 的 `release` 栏核对。
- [候选补丁](to-candidate.patch) 从修复版还原五个有变化的受检文件。已在全新副本中执行检查与应用，五项均与 [候选校验表](checksums.json) 的 `candidate` 栏相同。补丁仅用于复现历史候选结果，不应应用到实际工作区。候选版与修复版的版本区分依据是文件哈希，不依靠 CSV 中的协议参数。
- 脚本以下变量均使用绝对路径。令 `$entries` 为本报告目录、`$lab` 为只读的 .vs-motion-lab、`$work` 为本轮新建的独立临时目录，`$py` 为上述 Python 解释器。临时目录下的 sitecustomize.py 使用 [隔离审计钩子](../../motion-v3/verification.md)，拒绝除标准库回环 socketpair 以外的连接和域名解析。

```powershell
$ErrorActionPreference = 'Stop'
$env:PYTHONPATH = "$work;$lab/deps;$lab/motion-v2/repcount/deps"
$env:OMP_NUM_THREADS = '1'
$env:OPENBLAS_NUM_THREADS = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:TEMP = $work
$env:TMP = $work
$candidate = Join-Path $work 'candidate'
if (Test-Path -LiteralPath $candidate) { throw '候选目录已存在' }
Copy-Item -LiteralPath $release -Destination $candidate -Recurse
$patch = Join-Path $entries 'to-candidate.patch'
Push-Location -LiteralPath $candidate
try {
    git -c core.autocrlf=false apply --whitespace=nowarn --check $patch
    if ($LASTEXITCODE -ne 0) { throw '候选补丁与当前输入不同' }
    git -c core.autocrlf=false apply --whitespace=nowarn $patch
    if ($LASTEXITCODE -ne 0) { throw '候选补丁应用失败' }
} finally {
    Pop-Location
}
foreach ($variant in 'candidate','release') {
    $folder = if ($variant -eq 'candidate') { $candidate } else { $release }
    $filename = if ($variant -eq 'candidate') { 'checksums.json' } else { 'release-checksums.json' }
    $check = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $entries $filename) | ConvertFrom-Json
    foreach ($pair in $check.$variant.PSObject.Properties) {
        $sum = Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $folder $pair.Name)
        if ($sum.Hash -ne $pair.Value) { throw $pair.Name }
    }
}
```

## 执行与对照

```powershell
$tool = Join-Path $release 'VersionSport/tools/entry_video.py'
& $py -B -X utf8 $tool --app $candidate --lab $lab --out "$work/candidate-data" --version after --workers 4
if ($LASTEXITCODE -ne 0) { throw '候选全量回放失败' }
$ids = @(Import-Csv -LiteralPath "$work/candidate-data/video-after.csv" -Encoding UTF8 |
    Where-Object { $_.mode -eq 'native' -and $_.exercise -eq 'pushup' } |
    ForEach-Object { $_.id })
if ($ids.Count -ne 17) { throw '俯卧撑片段数与基线不同' }
& $py -B -X utf8 $tool --app $release --lab $lab --out "$work/release-data" --version after --workers 6 --ids $ids
if ($LASTEXITCODE -ne 0) { throw '修复版俯卧撑回放失败' }
& $py -B -X utf8 $tool --app $release --lab $lab --out "$work/release-data" --version after --ids $ids --collect
if ($LASTEXITCODE -ne 0) { throw '修复版俯卧撑汇总失败' }
& $py -B -X utf8 "$entries/trial.py" --app $release --lab $lab --out "$work/release-trial"
if ($LASTEXITCODE -ne 0) { throw '修复版试做回放失败' }
```

使用 `id` 与 `mode` 联合作键，将修复版全部俯卧撑行替换到候选版 73 行表中，其他行保持原值。两版均选择 `--version after`，要求新协议协商与最终确认。表内 `source` 标记实际执行版本。

- 仅从 `mode=native`、`reference_basis=published_total` 中按入口取非空计数，本次未就位与上传超限均保留空值，识别成功但无完整周期取零。每段绝对误差等于该入口计数与原片标注整段次数之差的绝对值，逐段等权。
- 仅当三个入口计次均非空时，计算最大值减最小值。工作段对照只用于入口差异。不得把同窗口近似标注当作原片或人工参考。
- 同片变更按主键对齐，分别比较三条入口计次、分数、工作窗口、质量和记录资格等字段，忽略汇总添加的来源列。保留工作窗口变化与质量降级的片段。
