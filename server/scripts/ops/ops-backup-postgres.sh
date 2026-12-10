#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/_common.sh"
load_env

require_dir "$SERVER_ROOT"
mkdir -p "$BACKUP_DIR"

if [[ -x "$SERVER_ROOT/scripts/backup-postgres.sh" ]]; then
  log "Running existing backup script"
  cd "$SERVER_ROOT"
  BAMBOOK_BACKUP_DIR="$BACKUP_DIR" bash "$SERVER_ROOT/scripts/backup-postgres.sh"
else
  if [[ -z "${DATABASE_URL:-}" ]]; then
    echo "DATABASE_URL is required for backup" >&2
    exit 1
  fi
  stamp="$(date '+%Y%m%d-%H%M%S')"
  file="$BACKUP_DIR/bambook-postgres-$stamp.dump"
  log "Running pg_dump to $file"
  # Prisma 接受 ?schema=public，libpq/pg_dump 不认；剥离 schema 参数并通过 PGPASSWORD 避免口令出现在进程命令行
  if command -v node >/dev/null 2>&1; then
    dump_url="$(node -e '
const u = new URL(process.env.DATABASE_URL);
u.searchParams.delete("schema");
u.password = "";
process.stdout.write(u.toString());
')"
    dump_password="$(node -e '
const u = new URL(process.env.DATABASE_URL);
process.stdout.write(u.password ? decodeURIComponent(u.password) : "");
')"
    if [[ -n "$dump_password" ]]; then
      PGPASSWORD="$dump_password" pg_dump "$dump_url" --format=custom --no-owner --no-acl --file="$file"
    else
      pg_dump "$dump_url" --format=custom --no-owner --no-acl --file="$file"
    fi
    unset dump_password
  else
    dump_url="$(printf '%s' "$DATABASE_URL" | sed -E 's/([?&])schema=[^&]*&/\1/g; s/[?&]schema=[^&]*$//')"
    pg_dump "$dump_url" --format=custom --no-owner --no-acl --file="$file"
  fi
fi

log "Recent backups"
ls -lh "$BACKUP_DIR" | tail -10
