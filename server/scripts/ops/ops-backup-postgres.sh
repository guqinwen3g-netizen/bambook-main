#!/usr/bin/env bash
# 统一备份入口：调用 mist-backup.mjs backup --mode=pg，
# 将 PostgreSQL（pg_dump -Fc）与 Mist 附件目录（files.tar.gz）+ SHA-256 manifest 一并备份，
# 且由 mist-backup.mjs 剥离连接串密码转入子进程 PGPASSWORD，绝不在命令行或 plist 暴露明文密码。
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/_common.sh"
load_env

require_dir "$SERVER_ROOT"
mkdir -p "$BACKUP_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "node runtime is required to run mist-backup.mjs" >&2
  exit 1
fi

MIST_BACKUP_SCRIPT="$SERVER_ROOT/scripts/mist-backup.mjs"
if [[ ! -f "$MIST_BACKUP_SCRIPT" ]]; then
  MIST_BACKUP_SCRIPT="$SCRIPT_DIR/../mist-backup.mjs"
fi
if [[ ! -f "$MIST_BACKUP_SCRIPT" ]]; then
  echo "Missing mist-backup.mjs script" >&2
  exit 1
fi

cmd=(node "$MIST_BACKUP_SCRIPT" backup --mode=pg "--out=$BACKUP_DIR")
if [[ -n "${BAMBOOK_BACKUP_RETENTION_DAYS:-}" ]]; then
  cmd+=("--retention-days=$BAMBOOK_BACKUP_RETENTION_DAYS")
fi
if [[ -n "${MIST_FILES_DIR:-}" ]]; then
  cmd+=("--files-dir=$MIST_FILES_DIR")
fi
if [[ -f "$SERVER_ROOT/.env" ]]; then
  cmd+=("--env-file=$SERVER_ROOT/.env")
fi

log "Running unified Mist + PostgreSQL backup (mist-backup.mjs backup --mode=pg)"
"${cmd[@]}"

log "Recent backups"
ls -lh "$BACKUP_DIR" | tail -10
