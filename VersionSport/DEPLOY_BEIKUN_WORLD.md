# Deploy VersionSport to yzfyz.beikun.world

This guide assumes an Ubuntu 22.04 or 24.04 x86_64 server and that DNS for `yzfyz.beikun.world` already points to the server.

## 1. Upload the project

Put this repository at:

- `/opt/versionsport/app/VersionSport`
- `/opt/versionsport/app/VersionSportMiniProgram`

## 2. Prepare the backend environment

```bash
cd /opt/versionsport/app/VersionSport
cp .env.example .env
```

Edit `.env` and set at least:

- `DB_HOST`
- `DB_PORT`
- `DB_USER`
- `DB_PASSWORD`
- `DB_NAME`
- `WECHAT_APP_ID` and `WECHAT_APP_SECRET` to enable WeChat login
- `AI_API_KEY` to enable external AI answers
- `ADMIN_PASSWORD` to provision an administrator
- `MEDIA_SIGNING_KEY` to keep private attachment links valid across API restarts and workers
- [SMS settings](../VersionSportMiniProgram/docs/sms-recovery.md) to enable phone verification and password recovery

Recommended production values:

```env
HOST=127.0.0.1
PORT=8001
ALLOWED_ORIGINS=https://yzfyz.beikun.world
TRUSTED_HOSTS=yzfyz.beikun.world,localhost,127.0.0.1
```

## 3. Install and start the service

```bash
chmod +x deploy/bootstrap_ubuntu.sh
bash deploy/bootstrap_ubuntu.sh
```

If you prefer to do it manually, the key files are:

- `deploy/versionsport.service`
- `deploy/nginx.beikun.world.conf`

## 4. Issue the TLS certificate

```bash
sudo certbot --nginx -d yzfyz.beikun.world
```

After that, verify:

```bash
curl https://yzfyz.beikun.world/health
```

## 5. Configure the WeChat Mini Program backend domains

In the WeChat Mini Program admin console, add these legal domains:

- request domain: `https://yzfyz.beikun.world`
- uploadFile domain: `https://yzfyz.beikun.world`
- downloadFile domain: `https://yzfyz.beikun.world`
- socket domain: `wss://yzfyz.beikun.world`

Important:

- Local DevTools settings only affect development. Configure the HTTPS and WSS domains for public access.
- After changing the legal domain list in the WeChat admin console, upload a new preview or trial build before testing again on a phone.

## 6. Mini Program code status

Set `RELEASE_API_BASE` in `VersionSportMiniProgram/utils/config.js` to your verified HTTPS origin. The socket address is derived from it. For device development use `DEVICE_API_BASE` as described in the [device guide](../VersionSportMiniProgram/docs/device-network.md). The simulator uses `LOCAL_DEV_HOST`.

The committed Nginx configuration assumes that a certificate for its host already exists on disk. For a new host, configure the HTTP virtual host and obtain the certificate before enabling the TLS virtual host.

## 7. Operational checks

```bash
sudo systemctl status versionsport
sudo journalctl -u versionsport -n 100 --no-pager
sudo nginx -t
curl https://yzfyz.beikun.world/health
```

## Notes

- The backend stores uploaded avatars under `VersionSport/uploads/avatars`.
- The Nginx config allows uploads up to 60 MB.
- The backend still listens on port `8001` internally and Nginx exposes it on `443`.
- If MySQL is on another host, open the DB firewall and update `.env`.
- Do not upload the local `.venv` folder from Windows to the server; let the bootstrap script recreate it on Linux.

## 8. Admin console

- Open `https://yzfyz.beikun.world/admin` in a browser.
- Sign in with the dedicated admin account from `.env` (`ADMIN_USERNAME` / `ADMIN_PASSWORD`).
