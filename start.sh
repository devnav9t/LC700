#!/usr/bin/env bash
# Starts the LC750 tracker on Linux and macOS and opens it in your browser.
#
#   ./start.sh                 local only (this computer)
#   ./start.sh --lan           also reachable from phones / tablets on your Wi-Fi
#   ./start.sh --lan --https   same, over HTTPS (needed to install the app on Android; see README)
#
# Environment: PORT (default 3000), NO_BROWSER=1 to skip opening a browser, plus the server's own
# variables (CSV_PATH, TESTS_PATH, ALLOWED_HOSTS, ...).
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found. Install it from https://nodejs.org (v18 or newer) and try again." >&2
  exit 1
fi
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Node.js $(node -v) is too old. Please install v18 or newer." >&2
  exit 1
fi

export PORT="${PORT:-3000}"
SCHEME=http
for arg in "$@"; do [ "$arg" = "--https" ] && SCHEME=https; done

# --https needs certificates; create them on first use.
if [ "$SCHEME" = https ] && { [ ! -f certs/cert.pem ] || [ ! -f certs/key.pem ]; }; then
  echo "No certificate found in certs/ - creating one..."
  node scripts/make_cert.js
fi

open_browser() {
  local url="$SCHEME://localhost:$PORT"
  sleep 1.5
  if command -v open >/dev/null 2>&1; then open "$url" >/dev/null 2>&1 || true            # macOS
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$url" >/dev/null 2>&1 || true   # Linux desktop
  fi
}
if [ -z "${NO_BROWSER:-}" ] && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ] || [ "$(uname)" = Darwin ]; }; then
  open_browser &
fi

exec node server.js "$@"
