#!/bin/bash
# Finder double-click entry point; do not depend on shell startup files.
cd -- "$(dirname -- "$0")" || exit 1

task_node=""
for candidate in "$(command -v node 2>/dev/null)" \
  /opt/homebrew/bin/node /usr/local/bin/node \
  "$HOME"/.nvm/versions/node/*/bin/node \
  "$HOME"/.volta/bin/node; do
  if [ -x "$candidate" ] && "$candidate" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' >/dev/null 2>&1; then
    task_node="$candidate"
    break
  fi
done

if [ -z "$task_node" ]; then
  printf '\n未找到 Node.js 22 或以上版本。\n请安装后再次双击 start.command。\n\n'
  read -r -p '按回车关闭窗口…' _
  exit 1
fi

printf '\nHongumi 本地下载器\n使用 Node：%s\n启动后自动打开浏览器；按 Control+C 停止。\n\n' "$task_node"
"$task_node" src/server.mjs &
task_server_pid=$!

# Open only after this server is alive and its local API is ready.
(
  for ((attempt = 0; attempt < 60; attempt++)); do
    kill -0 "$task_server_pid" 2>/dev/null || exit 0
    if /usr/bin/curl --noproxy '*' --fail --silent --connect-timeout 1 --max-time 1 \
      http://127.0.0.1:49621/api/bootstrap >/dev/null 2>&1; then
      kill -0 "$task_server_pid" 2>/dev/null || exit 0
      /usr/bin/open http://127.0.0.1:49621
      exit 0
    fi
    sleep 0.25
  done
) &
task_browser_pid=$!

cleanup() {
  kill "$task_browser_pid" 2>/dev/null || true
  if kill -0 "$task_server_pid" 2>/dev/null; then
    kill -TERM "$task_server_pid" 2>/dev/null || true
    wait "$task_server_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

wait "$task_server_pid"
task_status=$?
if [ "$task_status" -ne 0 ]; then
  printf '\n启动失败，请查看上方错误信息。\n'
  read -r -p '按回车关闭窗口…' _
fi
exit "$task_status"
