#!/usr/bin/env bash
# Builds the community go2rtc fork with the Nest fixes (bhamiltoncx/go2rtc,
# pinned to commit 4a9f51f) and switches the go2rtc container to it.
# Your go2rtc.yaml is untouched. Undo: bash ~/go2rtc_nestfix.sh undo
set -euo pipefail
COMMIT=4a9f51f
TAG="go2rtc-nestfix:$COMMIT"
SRC="$HOME/go2rtc-fork"
COMPOSE_DIR="$HOME/go2rtc"

cd "$COMPOSE_DIR"
FILE=$(ls docker-compose.yml docker-compose.yaml compose.yml compose.yaml 2>/dev/null | head -1 || true)
[ -n "$FILE" ] || { echo "No compose file found in $COMPOSE_DIR"; exit 1; }

if [ "${1:-}" = "undo" ]; then
  [ -f "$FILE.before-nestfix" ] || { echo "No backup ($FILE.before-nestfix) to restore."; exit 1; }
  cp "$FILE.before-nestfix" "$FILE"
  sudo docker compose up -d
  echo "Back on the original go2rtc image."
  exit 0
fi

echo "== Checking the printer isn't busy"
state=$(curl -s --max-time 3 http://127.0.0.1:7125/printer/objects/query?print_stats 2>/dev/null | grep -o '"state": *"[a-z]*"' | grep -o '[a-z]*"$' | tr -d '"' || true)
if [ "$state" = "printing" ] || [ "$state" = "paused" ]; then
  echo "Klipper reports a print in progress. The build uses all four CPU cores for several minutes; run this again after the print."
  exit 1
fi

echo "== Getting the fork at commit $COMMIT"
if [ -d "$SRC/.git" ]; then
  git -C "$SRC" fetch -q origin
else
  git clone -q https://github.com/bhamiltoncx/go2rtc "$SRC"
fi
git -C "$SRC" checkout -q "$COMMIT"

echo "== Building $TAG (5-15 minutes on a Pi 4)"
cd "$SRC"
sudo docker build -t "$TAG" -f docker/Dockerfile .

echo "== Switching the container to the new image"
cd "$COMPOSE_DIR"
[ -f "$FILE.before-nestfix" ] || cp "$FILE" "$FILE.before-nestfix"
sed -i -E "s#^([[:space:]]*image:[[:space:]]*).*go2rtc.*#\1$TAG#" "$FILE"
grep -n "image:" "$FILE"
sudo docker compose up -d

sleep 4
echo "== Running version:"
curl -s http://127.0.0.1:1984/api | grep -o '"revision":"[^"]*"\|"version":"[^"]*"' || echo "(couldn't reach go2rtc yet; give it a few seconds)"
echo
echo "Done. To go back to the original go2rtc: bash ~/go2rtc_nestfix.sh undo"
