#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/_common.sh"

require_dir "$SERVER_ROOT"
cd "$SERVER_ROOT"
load_env

log "Fetching GitHub updates"
git fetch --prune
current="$(git rev-parse --short HEAD)"
remote="$(git rev-parse --short '@{u}')"
log "Current commit: $current"
log "Remote commit:  $remote"

if [[ "$current" == "$remote" ]]; then
  log "Already up to date"
else
  log "Pulling with fast-forward only"
  git pull --ff-only
fi

log "Installing dependencies"
npm install --include=dev

log "Applying Prisma migrations"
npx prisma migrate deploy
npx prisma generate

log "Building server"
npm run build

log "Restarting main API ($MAIN_API_LABEL) and Mist API ($MIST_API_LABEL)"
launch_kickstart "$MAIN_API_LABEL"
launch_kickstart "$MIST_API_LABEL"

wait_for_health() {
  local name="$1"
  local url="$2"
  log "Waiting for $name health ($url)"
  for _ in {1..45}; do
    if curl -fsS --max-time 5 "$url"; then
      printf '\n'
      log "$name is healthy"
      return 0
    fi
    sleep 2
  done
  echo "Deploy finished but $name health check failed ($url)" >&2
  return 1
}

wait_for_health "main API (8081)" "$MAIN_API_URL"
wait_for_health "Mist API (8082)" "$MIST_API_URL"

log "Deploy completed (8081 + 8082 healthy)"
