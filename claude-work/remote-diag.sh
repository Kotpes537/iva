#!/usr/bin/env bash
# Iva diagnostics. Read-only: ничего не перезапускает, не удаляет, не деплоит.
export PATH=/root/.nvm/versions/node/v24.18.0/bin:/usr/local/bin:/usr/bin:/bin:/sbin:/usr/sbin
cd /root/iva 2>/dev/null || { echo "!! /root/iva not found"; exit 1; }
sec() { printf '\n\n===== %s =====\n' "$1"; }

sec "HOST"
date -Is; uptime; uname -a

sec "MEMORY"
free -h; echo "--- swap ---"; swapon --show || echo "no swap"

sec "DISK"
df -h /

sec "OOM / FATAL ZA 3 SUTOK"
journalctl --since "3 days ago" --no-pager -k 2>/dev/null | grep -iE "out of memory|oom-kill|killed process" | tail -40
echo "--- user units ---"
journalctl --user --since "3 days ago" --no-pager 2>/dev/null | grep -iE "FATAL ERROR|heap out of memory|JavaScript heap|oom|ENOMEM|Killed|Aborted" | tail -40

sec "SERVICES"
systemctl --user status iva.service iva-telegram-poll.service iva-telegram-userbot.service --no-pager -l 2>&1 | head -90

sec "RESTART HISTORY"
journalctl --user -u iva.service --since "3 days ago" --no-pager 2>/dev/null | grep -iE "Started|Stopped|Failed|Scheduled restart|Main process exited|Consumed" | tail -40

sec "TIMERS"
systemctl --user list-timers --all --no-pager 2>&1 | head -40

sec "GIT: chto realno zadeployeno"
git rev-parse --abbrev-ref HEAD; git rev-parse HEAD
git status -sb | head -30
echo "--- posledniye 10 kommitov ---"; git log --oneline -10
echo "--- izmeneniya za 3 sutok ---"; git log --since="3 days ago" --pretty="%h %ad %an %s" --date=iso

sec "NEKOMMICHENNYE IZMENENIYA"
git diff --stat | tail -40

sec "RUNTIME DIRS"
du -sh .eve .workflow-data data vault 2>/dev/null
echo "--- .eve detalno ---"; du -sh .eve/* 2>/dev/null | sort -h | tail -20
echo "--- svezhiye fajly v .workflow-data ---"
find .workflow-data -type f -printf '%TY-%Tm-%Td %TH:%TM %s %p\n' 2>/dev/null | sort | tail -15

sec "PROCESSES"
ps -eo pid,ppid,etime,rss,pcpu,cmd --sort=-rss | head -15
echo "--- max-old-space-size / NODE_OPTIONS ---"
grep -rniE "max.old.space|NODE_OPTIONS|MemoryMax|MemoryHigh" /root/.config/systemd/user/*.service /root/.config/systemd/user/*.d/*.conf /root/iva/package.json 2>/dev/null | head -20

sec "ENV (znacheniya klyuchej ne pokazyvayem)"
grep -E "^(MODEL_PROVIDER|GEMINI_MODEL|DEEPSEEK_MODEL|OLLAMA_MODEL|CODEX_MODEL|[A-Z_]*CONTEXT_WINDOW|WORKFLOW_[A-Z_]*|TELEGRAM_EXPOSED_TOOLS|IVA_PORT|TELEGRAM_IMAGE_MODE|VISION_MODEL)=" .env 2>/dev/null
echo "--- .env menyalsya ---"; stat -c '%y %n' .env

sec "POSTGRES QUEUE"
PGURL=$(grep -E "^WORKFLOW_POSTGRES_URL=" .env | cut -d= -f2-)
if [ -n "$PGURL" ]; then
  psql "$PGURL" -Atc "select table_name from information_schema.tables where table_schema='public'" 2>/dev/null | while read -r t; do
    printf '%-45s %s\n' "$t" "$(psql "$PGURL" -Atc "select count(*) from \"$t\"" 2>/dev/null)"
  done
  echo "--- razmer bazy ---"
  psql "$PGURL" -c "select pg_size_pretty(pg_database_size(current_database()))" 2>&1 | head -5
else
  echo "WORKFLOW_POSTGRES_URL ne najden"
fi

sec "IVA DOCTOR"
timeout 120 iva doctor 2>&1 | tail -60

sec "IVA STATUS"
timeout 60 iva status 2>&1 | tail -40

sec "LOG iva.service (200)"
journalctl --user -u iva.service -n 200 --no-pager 2>&1

sec "LOG iva-telegram-poll.service (120)"
journalctl --user -u iva-telegram-poll.service -n 120 --no-pager 2>&1

sec "LOG iva-telegram-userbot.service (80)"
journalctl --user -u iva-telegram-userbot.service -n 80 --no-pager 2>&1

sec "KONEC"
date -Is
