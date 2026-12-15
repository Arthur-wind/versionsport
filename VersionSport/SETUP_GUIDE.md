# VersionSport 后端本地启动

## 1. 准备 Python

使用 64 位 Python 3.12。进入仓库中的 `VersionSport` 目录，在 PowerShell 中运行以下命令。Windows 上 MediaPipe 的模型路径需要使用纯英文路径。若用户目录包含中文，用纯英文目录替换 `$versionsportVenv`，并在启动前设置 `$env:VERSIONSPORT_VENV = $versionsportVenv`。

```powershell
$versionsportVenv = Join-Path $env:LOCALAPPDATA 'VersionSport\venv'
py -3.12 -m venv $versionsportVenv
& (Join-Path $versionsportVenv 'Scripts\python.exe') -m pip install -r requirements.txt
if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
```

如果电脑已经安装 `uv`，可用 `uv venv --python 3.12 $versionsportVenv` 创建环境，然后用 `uv pip install --python $versionsportVenv -r requirements.txt` 安装依赖。后端会读取同目录的 `.env`，系统环境变量优先。

## 2. 初始化数据库

在 MySQL 8 或 MariaDB 11 的管理员会话中创建应用数据库和用户。把示例密码换成独立密码，并填写到 `.env` 的 `DB_PASSWORD`。如果已有应用库和数据库账号，直接配置对应的连接信息。

```sql
CREATE DATABASE IF NOT EXISTS versionsport_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'versionsport'@'127.0.0.1' IDENTIFIED BY 'replace-with-your-password';
GRANT ALL PRIVILEGES ON versionsport_db.* TO 'versionsport'@'127.0.0.1';
```

在 `VersionSport` 目录导入基础表结构和动作图片目录。使用 `.env` 中对应的库名、端口和用户名。这份脚本可以重复执行，原有数据会保留。

```powershell
mysql -h 127.0.0.1 -P 3306 -u versionsport -p --default-character-set=utf8mb4 --execute="SOURCE schema.sql" versionsport_db
```

## 3. 启动并检查后端

```powershell
.\start_server.bat
```

也可以在 IDE 中直接运行 `api_server.py`。Windows 下如果当前 Python 虚拟环境路径含中文，启动时会自动尝试使用 `VERSIONSPORT_VENV` 指定的环境，未指定时使用第 1 步准备的 `%LOCALAPPDATA%\VersionSport\venv`。请保留这个环境，动作识别需要从英文路径加载模型。重复启动时若提示「VersionSport 已在运行」，可以直接在微信开发者工具中编译小程序。修改后端代码或配置后，先停止原服务再启动。

在另一个终端检查服务与数据库。`status` 应显示 `healthy`，`database_status` 应显示 `connected`。

```powershell
Invoke-RestMethod http://127.0.0.1:8001/health
```

账号注册、训练记录、训练计划和签到使用本地数据库。启用管理员账号时填写 `ADMIN_USERNAME` 和独立的 `ADMIN_PASSWORD`。

### 微信登录

1. 本机后端监听 `127.0.0.1` 时，如果 `WECHAT_APP_ID` 为空，会读取同级小程序目录 `VersionSportMiniProgram/project.config.json` 的 `appid`。显式配置优先。局域网或部署环境需自行设置对应的 `WECHAT_APP_ID` 和 `WECHAT_APP_SECRET`。
2. 在[微信公众平台](https://mp.weixin.qq.com/)确认当前小程序的 AppID 和对应密钥。在后端 `VersionSport/.env` 中填写 `WECHAT_APP_SECRET`，密钥只留在服务端。不要把它写进小程序、提交到 Git 或发到聊天中。
3. 本机新版后端可直接读取保存后的微信配置。微信登录或微信注册页点「重新检测」即可。若由启动进程传入了环境变量，修改这些变量后需要重启后端。`/health` 中的 `wechat_login_ready` 只表示配置齐全，实际身份由微信验证。
4. 已通过微信注册的用户可直接登录。第一次使用微信时根据提示完成微信注册，原有账号仍使用账号密码登录。系统不会按昵称或手机号自动合并账号。

### 中文教练

七种动作的中文指导和热量记录查询随项目提供。登录后可连续提问。本地模型运行在 FastAPI 所在的电脑上，首次自由提问时加载，不打包到小程序内。

在另一台 Windows 电脑上复现本地模型时，先按第 1 步安装基础依赖，再将 [Qwen2.5-1.5B-Instruct 的 Q4_K_M 权重](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/blob/main/qwen2.5-1.5b-instruct-q4_k_m.gguf) 保存到 `%LOCALAPPDATA%\VersionSport\coach-model\qwen2.5-1.5b-instruct-q4_k_m.gguf`。也可以在后端的 `.env` 设置 `COACH_LOCAL_MODEL` 为模型绝对路径。权重文件的 SHA-256 为 `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`。使用 [llama-cpp-python 的 CPU 安装包](https://github.com/abetlen/llama-cpp-python#installation)，本机测试版本为 Python 3.12 x64 和 llama-cpp-python 0.3.19。

```powershell
uv pip install --python $versionsportVenv --only-binary :all: "https://github.com/abetlen/llama-cpp-python/releases/download/v0.3.19/llama_cpp_python-0.3.19-cp312-cp312-win_amd64.whl#sha256=1843b30d90e35296dbd9bd0b2b753b42f0fafa6aec6d2b1c0fff352f801bc89b"
```

如配置 `AI_API_KEY`，云端问答会将问题、近期对话、相关训练背景和用户资料发送到配置的模型服务。只有云端返回有效中文回答才扣减普通用户的云端提问次数。无密钥、额度已用完或云端响应不可用时，服务自动使用中文动作指南和本地模型。缺少模型文件、模型忙碌或生成失败时，仍可使用内置动作指导。修改配置后重启后端。

## 4. 联调微信小程序

在微信开发者工具导入仓库中的 `VersionSportMiniProgram` 目录。将开发环境的后端地址指向 `http://127.0.0.1:8001`，并在工具的本地设置中启用「不校验合法域名」。电脑模拟器默认可访问本机地址。

真机联调时，手机与电脑需要使用同一局域网。将后端 `.env` 的 `HOST` 改为 `0.0.0.0`，在 `TRUSTED_HOSTS` 的列表里追加电脑的局域网 IP，并在小程序 `utils/config.js` 中将 `LOCAL_DEV_HOST` 改为该 IP 和后端端口。修改后重新启动后端和编译小程序。

## 本机便携数据库重启

本机已在 `%LOCALAPPDATA%\VersionSport\mariadb-runtime` 初始化便携数据库时，将 `.env` 的 `DB_HOST` 设为 `127.0.0.1`、`DB_PORT` 设为 `33307`。每次重启电脑后，双击 `start_server.bat` 并保持窗口打开。启动脚本会复用正在运行的数据库，或先启动本机 MariaDB，确认能连接应用库后再启动后端。

浏览器打开 [健康检查](http://127.0.0.1:8001/health)，确认 `status` 为 `healthy`、`database_status` 为 `connected`。便携数据库的启动日志在 `%LOCALAPPDATA%\VersionSport\mariadb.log`。
