#!/usr/bin/env bash
# 僅限開發：準備一個 git worktree，讓多個 worktree 可以同時開發、不互相干擾。
#
# - 執行 npm ci
# - 在附加的 worktree（git worktree add 建立的）寫出它自己的 .env：
#   COMPOSE_PROJECT_NAME、DB_HOST_PORT、APP_HOST_PORT、TEST_DATABASE_URL。
#   埠號由 worktree 的絕對路徑算出，同一個路徑每次都得到同樣的值。
#   .env 已存在時只更新這四個 key，其他設定保留。
# - 主 clone 不改 .env，維持預設的 3306 / 3000 與 compose 專案名稱 haijie-lift-dev。
# - 不會啟動 docker。
#
# 可以重複執行。埠號和其他 worktree 撞到時，用 WORKTREE_PORT_OFFSET=<1-999> 指定偏移值再執行一次。
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$root"

echo "==> npm ci"
npm ci

git_dir="$(cd "$(git rev-parse --git-dir)" && pwd -P)"
common_dir="$(cd "$(git rev-parse --git-common-dir)" && pwd -P)"

if [ "$git_dir" = "$common_dir" ]; then
  echo "==> 這是主 clone：不修改 .env，使用預設的 DB 3306 / app 3000"
  exit 0
fi

if [ -n "${WORKTREE_PORT_OFFSET:-}" ]; then
  offset="$WORKTREE_PORT_OFFSET"
  if ! [[ "$offset" =~ ^[0-9]+$ ]] || [ "$offset" -lt 1 ] || [ "$offset" -gt 999 ]; then
    echo "WORKTREE_PORT_OFFSET 必須是 1 到 999 的整數：$offset" >&2
    exit 1
  fi
else
  # cksum 是 POSIX 工具，macOS 和 Linux 算出的值相同
  hash="$(printf '%s' "$root" | cksum | cut -d ' ' -f 1)"
  offset=$((hash % 999 + 1))
fi

db_port=$((13000 + offset))
app_port=$((14000 + offset))
slug="$(basename "$root" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n' '-')"
project="haijie-lift-${slug}-${offset}"
test_url="mysql://haijie:haijie@127.0.0.1:${db_port}/haijie_test"

env_file="$root/.env"
touch "$env_file"
tmp="$(mktemp "$env_file.XXXXXX")"
# 先刪掉這四個 key 的舊值（和上次寫入的註解），保留其他內容、去掉結尾空行，再把新值加在最後
marker="# 由 scripts/worktree-setup.sh 產生（依 worktree 路徑決定，重新執行會覆寫這幾行）"
awk -v marker="$marker" '$0 != marker && !/^[[:space:]]*(export[[:space:]]+)?(COMPOSE_PROJECT_NAME|DB_HOST_PORT|APP_HOST_PORT|TEST_DATABASE_URL)[[:space:]]*=/' \
  "$env_file" | awk 'NF { last = NR } { lines[NR] = $0 } END { for (i = 1; i <= last; i++) print lines[i] }' >"$tmp"
if [ -s "$tmp" ]; then
  echo >>"$tmp"
fi
cat >>"$tmp" <<EOF
${marker}
COMPOSE_PROJECT_NAME=${project}
DB_HOST_PORT=${db_port}
APP_HOST_PORT=${app_port}
TEST_DATABASE_URL=${test_url}
EOF
mv "$tmp" "$env_file"

cat <<EOF
==> 已寫入 .env
    COMPOSE_PROJECT_NAME=${project}
    DB_HOST_PORT=${db_port}
    APP_HOST_PORT=${app_port}
    TEST_DATABASE_URL=${test_url}
    後台：http://localhost:${app_port}
EOF
