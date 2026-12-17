# 微信真机调试与服务器连接

在自己的手机上调试，可以让手机直接连接同一局域网内的开发电脑。面向公网提供服务时，部署 `VersionSport` 的 FastAPI 后端，配置数据库和 HTTPS/WSS 域名。小程序前端由微信开发者工具编译、预览和上传。

## 先定位失败的环节

登录页的「重新检测」会向后端发送 `GET /health`。账号登录、微信登录、发送短信和提交验证码都依赖这个后端。切换登录方式无法修复网络问题。

| 现象 | 优先检查 |
| --- | --- |
| 真机尚未配置后端 | 在 [utils/config.js](../utils/config.js) 配置真机可达的地址，然后重新编译。地址缺失时请求不会发出。 |
| 微信拦截请求、域名未获授权 | 若请求地址是 `127.0.0.1` 或 `localhost`，手机访问的是自身。若是公网域名，核对当前 AppID 下对应接口的合法域名和端口。 |
| 连接被拒、无法连接或超时 | 从手机浏览器访问同一地址的 `/health`，检查后端进程、监听地址、端口、防火墙和局域网隔离。 |
| HTTP 400 且返回 Invalid host header | 检查后端 `TRUSTED_HOSTS` 是否包含请求用的 IP 或主机名，不带协议、端口和路径。 |
| HTTP 503 | 若为本项目的健康检查响应，检查 `schema_ready` 和 `database_status`。若由代理返回，先检查代理能否连到后端。 |
| HTTP 200 但 `wechat_login_ready` 为 false | 用户可尝试账号登录。由维护者核对后端微信登录配置，密钥只放在服务端。 |

## 同一局域网内调试

例子假设电脑的局域网 IPv4 为 `192.168.1.23`。先运行 `ipconfig` 获取自己电脑当前连接的地址。手机和电脑连接同一可信 Wi-Fi，使用同一网段，确保设备间允许互访。手机只使用移动网络时无法通过这条路径访问电脑。网络规则参见[微信网络文档镜像的局域网通信部分](https://m.w3cschool.cn/weixinapp/weixinapp-4w3c38sn.html)。

1. 在配置好测试数据库的隔离开发环境中，打开一个新的 PowerShell 窗口，进入仓库根目录。下面的变量只作用于该窗口及其子进程。将示例 IP 换成开发电脑的地址。已有后端进程不会自动加载新设置。

   ```powershell
   $env:HOST = '192.168.1.23'
   $env:PORT = '8001'
   $env:TRUSTED_HOSTS = '192.168.1.23,localhost,127.0.0.1'
   .\VersionSport\start_server.bat
   ```

2. 先在电脑、再在手机浏览器打开 `http://192.168.1.23:8001/health`。预期为 HTTP 200，`status` 为 `healthy`、`database_status` 为 `connected`、`schema_ready` 为 true。电脑可达而手机不可达时，检查访客网络隔离和防火墙。避免对公网开放开发端口或数据库。局域网 HTTP 仅用于测试数据，涉及真实密码、短信验证码和相机画面时使用 HTTPS/WSS。
3. 在 [utils/config.js](../utils/config.js) 将 `DEVICE_API_BASE` 设置为 `'http://192.168.1.23:8001'`，只填协议、地址和端口，不加 `/health`。重新编译并进入真机调试，点击「重新检测」。开发者工具的本地校验选项不会改变后端监听地址。
4. 测试结束后停止本次启动的进程并关闭该 PowerShell 窗口。清空个人局域网配置再共享代码。上例只监听局域网地址，切回模拟器默认地址时请用原本的回环监听配置重新启动测试服务。

## 各版本地址选择

| 运行环境 | 使用的配置 |
| --- | --- |
| 开发者工具模拟器 | `LOCAL_DEV_HOST`，默认 `127.0.0.1:8001` |
| 真机开发版 | `DEVICE_API_BASE`，可用局域网测试地址或 HTTPS 测试域名。留空时复用 `RELEASE_API_BASE` |
| 体验版和正式版 | `RELEASE_API_BASE`，使用 HTTPS 域名。WebSocket 由相同地址推导为 WSS |

公网联调时，在当前小程序的微信公众平台「开发设置 → 服务器域名」核对 `request`、`uploadFile`、`downloadFile` 对应的 HTTPS 域名和 `socket` 对应的 WSS 域名。若使用显式端口，前后配置应一致。域名需与受信任的有效证书相符。详见[微信小程序网络通信](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)及[网络文档镜像](https://m.w3cschool.cn/weixinapp/weixinapp-4w3c38sn.html)。

重新编译或更新体验版，开启正常域名校验，依次验证手机浏览器的健康检查、微信登录页检测、测试账号登录、上传和 AI 跟练连接。`/health` 成功只能证明 HTTP 服务可达，短信网关、微信授权和 WebSocket 仍需分别测试。
