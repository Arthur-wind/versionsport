#!/usr/bin/env bash
set -euo pipefail

APP_ROOT=/opt/versionsport/app
PROJECT_DIR=$APP_ROOT/VersionSport
SERVICE_FILE=/etc/systemd/system/versionsport.service
NGINX_FILE=/etc/nginx/sites-available/yzfyz.beikun.world.conf
UPLOAD_DIR=$PROJECT_DIR/uploads
AVATAR_DIR=$UPLOAD_DIR/avatars

sudo apt update
sudo apt install -y python3 python3-venv python3-pip nginx certbot python3-certbot-nginx libgl1 libglib2.0-0

if ! id -u versionsport >/dev/null 2>&1; then
  sudo useradd --system --create-home --shell /usr/sbin/nologin versionsport
fi

sudo mkdir -p /opt/versionsport/app
sudo chown -R "$USER":"$USER" /opt/versionsport

if [ ! -f "$PROJECT_DIR/.env" ]; then
  echo "Missing .env file at $PROJECT_DIR/.env"
  exit 1
fi

rm -rf "$PROJECT_DIR/.venv"
python3 -m venv "$PROJECT_DIR/.venv"
"$PROJECT_DIR/.venv/bin/pip" install --upgrade pip setuptools wheel
"$PROJECT_DIR/.venv/bin/pip" install -r "$PROJECT_DIR/requirements.txt"

sudo install -d -o versionsport -g www-data -m 775 "$UPLOAD_DIR"
sudo install -d -o versionsport -g www-data -m 775 "$AVATAR_DIR"

sudo cp "$PROJECT_DIR/deploy/versionsport.service" "$SERVICE_FILE"
sudo cp "$PROJECT_DIR/deploy/nginx.beikun.world.conf" "$NGINX_FILE"
sudo ln -sf "$NGINX_FILE" /etc/nginx/sites-enabled/beikun.world.conf
sudo nginx -t
sudo systemctl daemon-reload
sudo systemctl enable versionsport
sudo systemctl restart versionsport
sudo systemctl restart nginx

echo 'Next steps:'
echo '1. Copy VersionSport/.env.example to VersionSport/.env and fill in real secrets.'
echo '2. Run: sudo certbot --nginx -d yzfyz.beikun.world'
echo '3. Add https://yzfyz.beikun.world and wss://yzfyz.beikun.world to the WeChat Mini Program server domain settings.'
echo '4. If avatar uploads previously failed, rerun this script or at least run: sudo systemctl daemon-reload && sudo systemctl restart versionsport'
