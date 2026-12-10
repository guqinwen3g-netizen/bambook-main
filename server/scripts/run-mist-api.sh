#!/usr/bin/env bash
# Mac mini launchd KeepAlive 托管入口（Mist 工作区 API，默认 8082）。
# 仅负责加载环境变量、校验预构建产物并 exec node dist/mist/standalone.js；
# 绝不在 KeepAlive 重启路径执行联网安装或构建。
set -euo pipefail

APP_DIR="${BAMBOOK_MIST_API_DIR:-${BAMBOOK_MAIN_API_DIR:-$HOME/bambook-main-api}}"
LOG_PREFIX="[bambook-mist-api]"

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
  NODE_BIN_DIR="$(resolve_node_bin || true)"
  if [[ -n "$NODE_BIN_DIR" ]]; then
    export PATH="$NODE_BIN_DIR:$PATH"
  fi
fi
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"

if ! command -v node >/dev/null 2>&1; then
  echo "$LOG_PREFIX node runtime not found in PATH ($PATH)" >&2
  exit 1
fi

cd "$APP_DIR"

if [[ ! -f ".env" && ! -f ".env.local" ]]; then
  echo "$LOG_PREFIX missing .env or .env.local in $APP_DIR" >&2
  exit 1
fi

set -a
[[ -f ".env" ]] && source ".env"
[[ -f ".env.local" ]] && source ".env.local"
set +a

if [[ ! -f "dist/mist/standalone.js" ]]; then
  echo "$LOG_PREFIX missing prebuilt artifact dist/mist/standalone.js in $APP_DIR (run ops-deploy-main-api.sh or npm run build first)" >&2
  exit 1
fi

export NODE_ENV="${NODE_ENV:-production}"
export MIST_HOST="${MIST_HOST:-127.0.0.1}"
export MIST_PORT="${MIST_PORT:-8082}"

exec node dist/mist/standalone.js
