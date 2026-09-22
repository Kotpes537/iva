#!/usr/bin/env bash
set -euo pipefail

SRC=/root/iva-staging-telegram-20260718
DST=/root/iva
STAMP="$(date +%Y%m%d-%H%M%S)"

copy_file() {
  local path="$1" mode="${2:-0644}"
  install -D -m "$mode" "$SRC/$path" "$DST/$path"
}

test -d "$SRC/.output/server"
test -f /root/iva-backups/iva-pre-telegram-20260718-190112.tar.gz

copy_file agent/channels/telegram.ts
copy_file agent/tools/reminders.ts
copy_file scripts/telegram-poll.mjs
copy_file scripts/reminders/store.mjs
copy_file scripts/reminders/store.d.mts
copy_file scripts/reminders/dispatch.mjs
copy_file scripts/reminders/store.test.mjs
copy_file scripts/lib/telegram-send.mjs
copy_file scripts/memory/doctor.ts
copy_file scripts/setup.mjs
copy_file scripts/telegram-capabilities.mjs 0755
copy_file scripts/install-local-bot-api.sh 0755
copy_file scripts/enable-local-bot-api.sh 0755
copy_file deploy/telegram-bot-api.service
copy_file deploy/iva-telegram-poll.service
copy_file deploy/iva-reminders.service
copy_file package.json

NEW_OUTPUT="$DST/.output.telegram-$STAMP"
OLD_OUTPUT="$DST/.output.pre-telegram-$STAMP"
cp -a "$SRC/.output" "$NEW_OUTPUT"

systemctl --user stop iva-telegram-poll.service iva.service
mv "$DST/.output" "$OLD_OUTPUT"
mv "$NEW_OUTPUT" "$DST/.output"

systemctl --user daemon-reload
systemctl --user start iva.service
sleep 5
systemctl --user is-active --quiet iva.service
systemctl --user start iva-telegram-poll.service
sleep 3
systemctl --user is-active --quiet iva-telegram-poll.service
systemctl --user restart iva-reminders.timer

cd "$DST"
env PATH=/root/.nvm/versions/node/v24.17.0/bin:/usr/local/bin:/usr/bin:/bin \
  node --env-file=.env scripts/reminders/dispatch.mjs --status

printf 'DEPLOY_OK\n'
printf 'OLD_OUTPUT=%s\n' "$OLD_OUTPUT"
systemctl --user status iva.service iva-telegram-poll.service iva-reminders.timer --no-pager -l
