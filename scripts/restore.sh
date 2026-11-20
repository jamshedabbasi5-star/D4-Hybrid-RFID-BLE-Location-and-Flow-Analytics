#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: ./scripts/restore.sh backups/aiot_pg_YYYYMMDD_HHMMSS.sql.gz"
  exit 1
fi

BACKUP_FILE="$1"
gunzip -c "$BACKUP_FILE" | docker compose exec -T postgres psql -U "${POSTGRES_USER:-aiot_user}" "${POSTGRES_DB:-aiot_warehouse}"
echo "[restore] Restored PostgreSQL database from $BACKUP_FILE"
