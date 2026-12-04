#!/usr/bin/env bash
# Installs (or re-configures) the ChargePoint -> Adafruit IO reader on this Pi.
#   bash install.sh          first install, or change logins / renew the token
#   bash install.sh remove   stop and remove the service (keeps ~/ev-charger)
set -euo pipefail
APP="$HOME/ev-charger"
BASE="https://theethome.com/tools/ev_charger"
LIB_VERSION="2.4.0"
SERVICE=ev-charger

if [ "${1:-}" = "remove" ]; then
  sudo systemctl disable --now "$SERVICE" 2>/dev/null || true
  sudo rm -f "/etc/systemd/system/$SERVICE.service"
  sudo systemctl daemon-reload
  echo "Service removed. Files are still in $APP (delete that folder to remove them)."
  exit 0
fi

mkdir -p "$APP"
cd "$APP"

echo "== Downloading the reader"
curl -fsSL "$BASE/ev_charger.py" -o ev_charger.py

if [ ! -x venv/bin/python ]; then
  echo "== Creating a Python environment (one time, a minute or two)"
  python3 -m venv venv
fi
./venv/bin/pip install -q --upgrade pip
./venv/bin/pip install -q "python-chargepoint==$LIB_VERSION"

echo
echo "== Logins (stored only in $APP/config.env, readable by you alone)"
read -rp "ChargePoint account email: " CP_USERNAME
echo
echo "ChargePoint often blocks password logins from scripts, so a browser token works best:"
echo "  1. On your PC, open https://driver.chargepoint.com in Chrome and sign in."
echo "  2. Press F12 -> Application -> Cookies, and type 'sess' in the Filter box."
echo "  3. Copy the Value of coulomb_sess. If there's none, copy auth-session instead"
echo "     (a long value starting with eyJ); it's exchanged automatically."
read -rsp "Paste the token (hidden; Enter to skip and use a password): " CP_COULOMB_TOKEN; echo
CP_PASSWORD=""
if [ -z "$CP_COULOMB_TOKEN" ]; then
  read -rsp "ChargePoint password (hidden): " CP_PASSWORD; echo
fi
echo
echo "Adafruit IO key: io.adafruit.com -> the key icon (My Key) -> Active Key"
read -rp "Adafruit IO username [etilberg]: " AIO_USERNAME
AIO_USERNAME="${AIO_USERNAME:-etilberg}"
read -rsp "Adafruit IO key (hidden): " AIO_KEY; echo

umask 077
cat > config.env <<EOF
CP_USERNAME="$CP_USERNAME"
CP_COULOMB_TOKEN="$CP_COULOMB_TOKEN"
CP_PASSWORD="$CP_PASSWORD"
AIO_USERNAME="$AIO_USERNAME"
AIO_KEY="$AIO_KEY"
EOF
chmod 600 config.env
umask 022

echo
echo "== Test run"
if ! ./venv/bin/python ev_charger.py --once; then
  echo
  echo "The test run failed; see the message above. Nothing was installed as a service."
  echo "Fix the login and run this again:  bash $APP/install.sh"
  exit 1
fi
echo "== Installing the service (starts now and on every boot)"
sudo tee "/etc/systemd/system/$SERVICE.service" >/dev/null <<EOF
[Unit]
Description=ChargePoint Home Flex -> Adafruit IO for ETHome
After=network-online.target
Wants=network-online.target

[Service]
User=$USER
WorkingDirectory=$APP
ExecStart=$APP/venv/bin/python $APP/ev_charger.py
Restart=always
RestartSec=60
Nice=10
MemoryMax=120M

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now "$SERVICE"
echo
echo "Done. Check it with:  journalctl -u $SERVICE -n 20"
echo "Renew the token later: bash $APP/install.sh   |   Remove: bash $APP/install.sh remove"
cp "$0" "$APP/install.sh" 2>/dev/null || curl -fsSL "$BASE/install.sh" -o "$APP/install.sh"
