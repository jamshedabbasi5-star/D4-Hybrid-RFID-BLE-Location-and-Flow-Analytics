#!/usr/bin/env bash
set -euo pipefail

if [ ! -f .env ]; then
  cp .env.example .env
  echo "[setup] Created .env from .env.example. Update secrets before production deployment."
fi

mkdir -p data backups
docker compose up -d --build
echo "[setup] Stack starting. Inspect status with: docker compose ps"
echo "[setup] Access UI at: http://localhost:${APP_PORT:-8080}"
