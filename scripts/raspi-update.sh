#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE_NAME="${STATEFUL_SERVICE_NAME:-stateful-ai-proxy.service}"

cd "$APP_DIR"
echo "[update] Pulling latest changes in $APP_DIR..."
git pull --ff-only

echo "[update] Installing dependencies..."
npm ci --no-audit --no-fund

echo "[update] Building TypeScript..."
npm run build

echo "[update] Restarting $SERVICE_NAME..."
sudo systemctl restart "$SERVICE_NAME"
sudo systemctl --no-pager --full status "$SERVICE_NAME" | head -n 20

echo "[update] Done. Health check:"
curl -fsS http://127.0.0.1:4310/health || true
echo ""
