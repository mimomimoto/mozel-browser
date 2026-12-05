#!/usr/bin/env bash
# Launches the built app as a regular macOS GUI process (through LaunchServices) and makes sure
# it is running. Use this instead of `npx electron .` when launching from an agent or a
# non-interactive shell: a child of such a shell cannot be activated by clicking (LaunchServices
# error -600), and `open` may hand the process over in a stopped state (T) that needs SIGCONT.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
app="$root/node_modules/electron/dist/Electron.app"
[ -d "$root/dist/main" ] || (cd "$root" && npm run build)
open -n "$app" --env MOZEL_DEV="${MOZEL_DEV:-1}" --args "$root"
for _ in 1 2 3 4 5 6 7 8 9 10; do
  sleep 1
  pid="$(pgrep -f "Electron.app/Contents/MacOS/Electron $root" | head -1 || true)"
  [ -n "$pid" ] || continue
  state="$(ps -o stat= -p "$pid" | tr -d ' ')"
  if [[ "$state" == T* ]]; then kill -CONT "$pid"; echo "resumed stopped process $pid"; fi
  echo "Mozel running (pid $pid)"; exit 0
done
echo "Mozel did not start" >&2; exit 1
