#!/usr/bin/env bash
set -euo pipefail

SOURCE=/root/iva-backups/iva-v0.2.3-before-v0.2.5-20260716-221257/.env.bak.before-final-gpt55.20260710-082720
TARGET=/root/iva/.env
BACKUP="/root/iva/.env.bak.before-telegram-api-keys.$(date +%Y%m%d-%H%M%S)"

test -f "$SOURCE"
test -f "$TARGET"

api_id="$(sed -n 's/^TELEGRAM_API_ID=//p' "$SOURCE" | tail -n 1 | tr -d '\r')"
api_hash="$(sed -n 's/^TELEGRAM_API_HASH=//p' "$SOURCE" | tail -n 1 | tr -d '\r')"

[[ "$api_id" =~ ^[0-9]+$ ]]
[[ "$api_hash" =~ ^[0-9a-fA-F]{32}$ ]]

cp -a "$TARGET" "$BACKUP"

upsert() {
  local key="$1" value="$2"
  if grep -q "^${key}=" "$TARGET"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$TARGET"
  else
    printf '%s=%s\n' "$key" "$value" >> "$TARGET"
  fi
}

upsert TELEGRAM_API_ID "$api_id"
upsert TELEGRAM_API_HASH "$api_hash"
chmod 600 "$TARGET" "$BACKUP"

echo "Telegram API credentials restored from protected backup."
echo "Backup: $BACKUP"
