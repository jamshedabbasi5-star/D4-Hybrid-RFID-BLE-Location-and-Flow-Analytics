#!/usr/bin/env bash
set -euo pipefail

mkdir -p backups
TS=$(date +%Y%m%d_%H%M%S)
BACKUP_FILE="backups/aiot_pg_${TS}.sql.gz"

docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-aiot_user}" "${POSTGRES_DB:-aiot_warehouse}" | gzip > "$BACKUP_FILE"
echo "[backup] PostgreSQL backup written to $BACKUP_FILE"
