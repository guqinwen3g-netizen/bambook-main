#!/usr/bin/env bash
set -euo pipefail

resolve_node_bin() {
  local nvm_dir="${NVM_DIR:-$HOME/.nvm}"
  if [[ -d "$nvm_dir/versions/node" ]]; then
    local best_v22=""
    best_v22="$(ls -1 "$nvm_dir/versions/node" 2>/dev/null | grep -E '^v22\.[0-9]+\.[0-9]+$' | sed 's/^v//' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1 || true)"
    if [[ -n "$best_v22" && -x "$nvm_dir/versions/node/v$best_v22/bin/node" ]]; then
      printf '%s' "$nvm_dir/versions/node/v$best_v22/bin"
      return 0
    fi
    local best_any=""
    best_any="$(ls -1 "$nvm_dir/versions/node" 2>/dev/null | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sed 's/^v//' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1 || true)"
    if [[ -n "$best_any" && -x "$nvm_dir/versions/node/v$best_any/bin/node" ]]; then
      printf '%s' "$nvm_dir/versions/node/v$best_any/bin"
      return 0
    fi
  fi
  local candidate
  for candidate in /opt/homebrew/bin /usr/local/bin /usr/bin; do
    if [[ -x "$candidate/node" ]]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

if [[ -n "${BAMBOOK_NODE_BIN:-}" ]]; then
  export PATH="$BAMBOOK_NODE_BIN:$PATH"
elif ! command -v node >/dev/null 2>&1; then
  _resolved_node_bin="$(resolve_node_bin || true)"
  if [[ -n "$_resolved_node_bin" ]]; then
    export PATH="$_resolved_node_bin:$PATH"
  fi
  unset _resolved_node_bin
fi
export PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

COMMON_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_REPO_ROOT="$(cd "$COMMON_SCRIPT_DIR/../../.." && pwd)"
SERVER_ROOT="${SERVER_ROOT:-$HOME/bambook-main-api}"
if [[ -d "$SERVER_ROOT/.." ]]; then
  REPO_ROOT="${REPO_ROOT:-$(cd "$SERVER_ROOT/.." && pwd)}"
else
  REPO_ROOT="${REPO_ROOT:-$DEFAULT_REPO_ROOT}"
fi
PANEL_ROOT="${PANEL_ROOT:-$SERVER_ROOT/ops-panel}"
MAIN_API_LABEL="${BAMBOOK_MAIN_API_LABEL:-com.bambook.main-data-api}"
MIST_API_LABEL="${BAMBOOK_MIST_API_LABEL:-com.bambook.mist-api}"
MELO_TTS_LABEL="${BAMBOOK_MELO_TTS_LABEL:-com.bambook.melo-tts}"
CLOUDFLARE_LABEL="${BAMBOOK_CLOUDFLARE_LABEL:-com.cloudflare.bambook.api}"
OPS_PANEL_LABEL="${BAMBOOK_OPS_PANEL_LABEL:-com.bambook.ops-panel}"
MAIN_API_URL="${BAMBOOK_OPS_MAIN_API_URL:-http://127.0.0.1:8081/api/health}"
MIST_API_URL="${BAMBOOK_OPS_MIST_API_URL:-http://127.0.0.1:8082/api/health}"
KNOWLEDGE_API_URL="${BAMBOOK_OPS_KNOWLEDGE_API_URL:-http://127.0.0.1:8091/bambook/kb/health}"
LOCAL_PUBLIC_API_URL="${BAMBOOK_OPS_LOCAL_PUBLIC_API_URL:-http://127.0.0.1:8091/bambook/kb/health}"
PUBLIC_API_URL="${BAMBOOK_OPS_PUBLIC_API_URL:-https://jiangsupanda.com/bambook/api/health}"
PUBLIC_MIST_API_URL="${BAMBOOK_OPS_PUBLIC_MIST_API_URL:-}"
PUBLIC_KNOWLEDGE_URL="${BAMBOOK_OPS_PUBLIC_KNOWLEDGE_URL:-https://jiangsupanda.com/bambook/kb/health}"
PUBLIC_OPS_URL="${BAMBOOK_OPS_PUBLIC_OPS_URL:-https://ops.jiangsupanda.com/ops/}"
RETIRED_OPS_URL="${BAMBOOK_OPS_RETIRED_OPS_URL:-https://jiangsupanda.com/bambook/ops/}"
RETIRED_WEBAPP_URL="${BAMBOOK_OPS_RETIRED_WEBAPP_URL:-https://jiangsupanda.com/bambookos/}"
BACKUP_DIR="${BAMBOOK_BACKUP_DIR:-/Users/Shared/BambookBackups}"

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

load_env() {
  set -a
  [[ -f "$SERVER_ROOT/.env" ]] && source "$SERVER_ROOT/.env"
  [[ -f "$SERVER_ROOT/.env.local" ]] && source "$SERVER_ROOT/.env.local"
  [[ -f "$PANEL_ROOT/.env" ]] && source "$PANEL_ROOT/.env"
  [[ -f "$PANEL_ROOT/.env.local" ]] && source "$PANEL_ROOT/.env.local"
  set +a
}

launch_kickstart() {
  local label="$1"
  launchctl kickstart -k "gui/$(id -u)/$label"
}

require_dir() {
  local dir="$1"
  if [[ ! -d "$dir" ]]; then
    echo "Missing directory: $dir" >&2
    exit 1
  fi
}
