#!/usr/bin/env bash
set -Eeuo pipefail
PS4='+ switch:${LINENO}: '
set -x

old=/root/iva/versions/0.4.0-f8b6ac22372a+85272e27
new=/root/iva/versions/0.4.0-clean-20260903
committed=0

restore_old() {
  rc=$?
  if [[ $committed -eq 0 ]]; then
    echo "SWITCH_FAILED rc=$rc; restoring previous release"
    systemctl --user stop iva-telegram-poll.service iva-telegram-userbot.service iva.service || true
    ln -sfn "$old" /root/iva/current
    install -d -m 0700 /root/iva/.eve/.workflow-data /root/iva/data/run-status.d
    systemctl --user reset-failed iva.service iva-telegram-poll.service iva-telegram-userbot.service || true
    systemctl --user start iva.service || true
    sleep 12
    systemctl --user start iva-telegram-userbot.service iva-telegram-poll.service || true
  fi
  exit "$rc"
}
trap restore_old EXIT

test "$(readlink -f /root/iva/current)" = "$old"
test -s "$new/.output/server/index.mjs"
test -f "$new/.env"
test -x "$new/services/telegram-userbot/.venv/bin/python"

systemctl --user stop iva-telegram-poll.service iva-telegram-userbot.service iva.service || true
ln -sfn "$new" /root/iva/current
install -d -m 0700 /root/iva/.eve/.workflow-data /root/iva/data/run-status.d
systemctl --user reset-failed iva.service iva-telegram-poll.service iva-telegram-userbot.service || true
systemctl --user start iva.service

healthy=0
for _ in $(seq 1 30); do
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 2 http://127.0.0.1:8723/ 2>/dev/null || true)
  if [[ -n "$code" && "$code" != 000 ]]; then
    healthy=1
    echo "IVA_HTTP=$code"
    break
  fi
  sleep 3
done
[[ $healthy -eq 1 ]]

systemctl --user start iva-telegram-userbot.service
sleep 4
systemctl --user start iva-telegram-poll.service
poll_ready=0
for _ in $(seq 1 20); do
  if [[ "$(systemctl --user is-active iva-telegram-poll.service || true)" = active ]]; then
    poll_ready=1
    break
  fi
  sleep 3
done
[[ $poll_ready -eq 1 ]]

test "$(systemctl --user is-active iva.service)" = active
test "$(systemctl --user is-active iva-telegram-userbot.service)" = active
test "$(systemctl --user is-active iva-telegram-poll.service)" = active

committed=1
trap - EXIT
echo SWITCH_COMMITTED
