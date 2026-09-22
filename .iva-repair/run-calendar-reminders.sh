#!/usr/bin/env bash
set -euo pipefail

# Resolve the currently installed nvm Node. The active Iva release may change,
# while this calendar integration is intentionally stored outside that release.
NODE="$(find /root/.nvm/versions/node -maxdepth 3 -type f -path '*/bin/node' -print 2>/dev/null | sort -V | tail -n 1)"
if [[ -z "$NODE" || ! -x "$NODE" ]]; then
  echo "calendar-reminders: Node runtime is unavailable" >&2
  exit 1
fi

export PATH="$(dirname "$NODE"):${PATH:-/usr/local/bin:/usr/bin:/bin}"
exec "$NODE" /root/iva/data/custom/calendar-reminders.mjs
