#!/usr/bin/env bash
# Seed base tables (RBAC, DataDict, SystemConfig, Sequence, PermissionScope, MOQ thresholds) via npm run seed:base.
# Idempotent — safe to re-run.
set -euo pipefail
source "$(dirname "$0")/_common.sh"
load_env

require_dir "$SERVER_ROOT"
cd "$SERVER_ROOT"

log "Seeding base tables (npm run seed:base)..."
npm run seed:base

log "Restarting main API ($MAIN_API_LABEL)..."
launch_kickstart "$MAIN_API_LABEL"

log "Restarting Mist API ($MIST_API_LABEL)..."
launch_kickstart "$MIST_API_LABEL"

log "Done."
