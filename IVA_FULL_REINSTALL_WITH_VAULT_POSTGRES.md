# Iva: полная переустановка с сохранением vault и запуском на Postgres

Этот документ описывает жесткую переустановку Iva на чистую копию проекта с попыткой сохранить память (`vault`) и секреты (`.env`), а Workflow runtime сразу перенести на PostgreSQL.

Проверенный сценарий: старая установка ломается, но нужно сохранить память и поднять Iva заново из ветки `codex/iva-prod`.

## Что будет сохранено

- `/root/iva/.env` -> `/root/iva-env-backup-YYYYMMDD-HHMMSS.env`
- `/root/iva/vault` -> `/root/iva-vault-backup-YYYYMMDD-HHMMSS.tgz`

Не отправляй содержимое `.env` в чат. Там токены Telegram, Ollama, Deepgram, Tavily и Telegram MCP session string.

## Что будет удалено

- `/root/iva`
- user systemd units Iva: `/root/.config/systemd/user/iva*.service`, `/root/.config/systemd/user/iva*.timer`
- старая база PostgreSQL `iva_workflow`
- тестовая база PostgreSQL `iva_workflow_probe`
- пользователь PostgreSQL `iva_workflow`

Vault будет восстановлен из архива, если архив удалось создать.

## Полный скрипт переустановки

Выполнять на VPS под `root`.

```bash
cat > /root/iva-nuke-postgres-install.sh <<'BASH'
#!/usr/bin/env bash
set +e

TS="$(date +%Y%m%d-%H%M%S)"
OLD_IVA="/root/iva"
ENV_BAK="/root/iva-env-backup-$TS.env"
VAULT_BAK="/root/iva-vault-backup-$TS.tgz"

echo "1/14 Стоп старых сервисов"
systemctl --user stop iva-telegram-poll.service iva-telegram-mcp.service iva.service 2>/dev/null || true
systemctl --user reset-failed 2>/dev/null || true

echo "2/14 Бэкап .env и vault"
[ -f "$OLD_IVA/.env" ] && cp "$OLD_IVA/.env" "$ENV_BAK" && echo "env backup: $ENV_BAK"
[ -d "$OLD_IVA/vault" ] && tar -czf "$VAULT_BAK" -C "$OLD_IVA" vault && echo "vault backup: $VAULT_BAK"

echo "3/14 Удаляю старую Iva и user-unit файлы"
rm -rf /root/iva
rm -f /root/.config/systemd/user/iva*.service /root/.config/systemd/user/iva*.timer
systemctl --user daemon-reload 2>/dev/null || true

echo "4/14 Ставлю/пересоздаю PostgreSQL"
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql postgresql-client git curl

systemctl enable --now postgresql

PG_PASS="$(openssl rand -hex 24)"
sudo -u postgres psql -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='iva_workflow';" || true
sudo -u postgres dropdb --if-exists iva_workflow
sudo -u postgres dropdb --if-exists iva_workflow_probe
sudo -u postgres dropuser --if-exists iva_workflow
sudo -u postgres createuser iva_workflow
sudo -u postgres createdb -O iva_workflow iva_workflow
sudo -u postgres psql -c "ALTER USER iva_workflow WITH PASSWORD '$PG_PASS';"

PG_URL="postgres://iva_workflow:${PG_PASS}@127.0.0.1:5432/iva_workflow"

echo "5/14 Клонирую Iva"
git clone -b codex/iva-prod https://github.com/mamysh/iva.git /root/iva
cd /root/iva || exit 0

echo "6/14 Запускаю установщик Iva"
echo "В мастере: язык русский, каталог vault оставь: vault, порт: 8723, systemd/autostart: yes."
bash install.sh

echo "7/14 Останавливаю после мастера, чтобы включить Postgres"
systemctl --user stop iva-telegram-poll.service iva.service 2>/dev/null || true

echo "8/14 Возвращаю старый .env, если он был"
if [ -f "$ENV_BAK" ]; then
  cp "$ENV_BAK" /root/iva/.env
fi

echo "9/14 Включаю Postgres в .env"
sed -i '/^WORKFLOW_TARGET_WORLD=/d' .env
sed -i '/^WORKFLOW_POSTGRES_URL=/d' .env
sed -i '/^DATABASE_URL=/d' .env
sed -i '/^POSTGRES_URL=/d' .env
sed -i '/^WORKFLOW_POSTGRES_WORKER_CONCURRENCY=/d' .env
sed -i '/^WORKFLOW_POSTGRES_MAX_POOL_SIZE=/d' .env

cat >> .env <<EOF
WORKFLOW_TARGET_WORLD=@workflow/world-postgres
WORKFLOW_POSTGRES_URL=$PG_URL
DATABASE_URL=$PG_URL
POSTGRES_URL=$PG_URL
WORKFLOW_POSTGRES_WORKER_CONCURRENCY=4
WORKFLOW_POSTGRES_MAX_POOL_SIZE=8
EOF

echo "10/14 Восстанавливаю vault, если был"
if [ -f "$VAULT_BAK" ]; then
  rm -rf /root/iva/vault
  tar -xzf "$VAULT_BAK" -C /root/iva || true
fi

echo "11/14 Подбираю рабочую версию @workflow/world-postgres"
set -a
source .env
set +a

sudo -u postgres createdb -O iva_workflow iva_workflow_probe 2>/dev/null || true
PROBE_URL="postgres://iva_workflow:${PG_PASS}@127.0.0.1:5432/iva_workflow_probe"

VERSIONS="$(npm view @workflow/world-postgres versions --json | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{let a=JSON.parse(s); console.log(a.filter(v=>/^5\.0\.0-beta\./.test(v)).reverse().join("\n"))})')"

FOUND=""

for v in $VERSIONS; do
  echo "test $v"
  npm install --silent --save-exact "@workflow/world-postgres@$v" >/tmp/iva-npm-pg.log 2>&1

  psql "$PROBE_URL" >/dev/null 2>&1 <<'SQL'
DROP SCHEMA IF EXISTS workflow CASCADE;
DROP SCHEMA IF EXISTS graphile_worker CASCADE;
DROP SCHEMA IF EXISTS graphile_worker_private CASCADE;
DROP SCHEMA IF EXISTS drizzle CASCADE;
DROP TABLE IF EXISTS public.__drizzle_migrations CASCADE;
SQL

  WORKFLOW_POSTGRES_URL="$PROBE_URL" DATABASE_URL="$PROBE_URL" POSTGRES_URL="$PROBE_URL" ./node_modules/.bin/workflow-postgres-setup >/tmp/iva-pg-setup.log 2>&1
  TABLES="$(psql "$PROBE_URL" -Atc "select coalesce(to_regclass('workflow.workflow_runs')::text,''), coalesce(to_regclass('workflow.workflow_hooks')::text,'');" 2>/dev/null)"
  echo "tables=$TABLES"

  if echo "$TABLES" | grep -q 'workflow.workflow_runs|workflow.workflow_hooks'; then
    FOUND="$v"
    break
  fi
done

if [ -z "$FOUND" ]; then
  echo "FAIL: не нашел версию @workflow/world-postgres, которая создает workflow таблицы"
  echo "Последний лог:"
  tail -n 80 /tmp/iva-pg-setup.log
  exit 0
fi

echo "FOUND=$FOUND"

echo "12/14 Накатываю Postgres runtime на основную БД"
npm install --save-exact "@workflow/world-postgres@$FOUND"

psql "$WORKFLOW_POSTGRES_URL" <<'SQL'
DROP SCHEMA IF EXISTS workflow CASCADE;
DROP SCHEMA IF EXISTS graphile_worker CASCADE;
DROP SCHEMA IF EXISTS graphile_worker_private CASCADE;
DROP SCHEMA IF EXISTS drizzle CASCADE;
DROP TABLE IF EXISTS public.__drizzle_migrations CASCADE;
SQL

WORKFLOW_POSTGRES_URL="$WORKFLOW_POSTGRES_URL" DATABASE_URL="$WORKFLOW_POSTGRES_URL" POSTGRES_URL="$WORKFLOW_POSTGRES_URL" ./node_modules/.bin/workflow-postgres-setup

echo "13/14 Проверяю таблицы"
psql "$WORKFLOW_POSTGRES_URL" -c "select to_regclass('workflow.workflow_runs') as runs, to_regclass('workflow.workflow_hooks') as hooks;"

echo "14/14 Сборка и запуск"
rm -rf .output
npm run build

systemctl --user daemon-reload
systemctl --user enable iva.service iva-telegram-poll.service 2>/dev/null || true
systemctl --user start iva.service
sleep 10
systemctl --user start iva-telegram-poll.service
sleep 5

systemctl --user status iva.service iva-telegram-poll.service --no-pager
BASH

bash /root/iva-nuke-postgres-install.sh 2>&1 | tee /root/iva-nuke-postgres-install.log
```

## Если скрипт остановился на FAIL

Не продолжать руками. Смотреть последние строки:

```bash
tail -n 120 /root/iva-nuke-postgres-install.log
```

Типовая причина: версия `@workflow/world-postgres` не создала таблицы:

```text
workflow.workflow_runs
workflow.workflow_hooks
```

Без этих таблиц Iva будет получать Telegram-сообщения, но падать внутри Workflow runtime.

## Проверка после успешной установки

Проверить таблицы Postgres:

```bash
cd /root/iva
set -a
source .env
set +a

psql "$WORKFLOW_POSTGRES_URL" -c "select to_regclass('workflow.workflow_runs') as runs, to_regclass('workflow.workflow_hooks') as hooks;"
```

Ожидаемый результат:

```text
          runs          |          hooks
------------------------+-------------------------
 workflow.workflow_runs | workflow.workflow_hooks
```

Проверить сервисы:

```bash
systemctl --user status iva.service iva-telegram-poll.service --no-pager
```

Ожидаемо:

```text
Active: active (running)
```

Проверить Telegram:

```text
/new
привет
```

Бот должен ответить.

## Контроль нагрузки

```bash
top -b -n 1 | head -n 20
```

Проверить процессы Iva, Telegram poller, Node и Postgres:

```bash
ps -eo pid,etime,%cpu,%mem,rss,cmd | grep -E 'iva|telegram-poll|node|postgres' | grep -v grep
```

## Быстрая диагностика

Статус:

```bash
systemctl --user status iva.service iva-telegram-poll.service --no-pager
```

Логи Iva:

```bash
journalctl --user -u iva.service -f
```

Логи Telegram poller:

```bash
journalctl --user -u iva-telegram-poll.service -f
```

Последние ошибки Iva:

```bash
journalctl --user -u iva.service --since "10 minutes ago" --no-pager | tail -n 160
```

Последние ошибки Telegram poller:

```bash
journalctl --user -u iva-telegram-poll.service --since "10 minutes ago" --no-pager | tail -n 100
```

## Где лежат бэкапы

Секреты:

```bash
ls -la /root/iva-env-backup-*.env
```

Vault:

```bash
ls -la /root/iva-vault-backup-*.tgz
```

Лог установки:

```bash
ls -la /root/iva-nuke-postgres-install.log
```

## Важные замечания

- `.env` содержит секреты. Его нельзя отправлять в чат или публиковать.
- `vault` содержит память Iva. Его лучше дополнительно хранить в приватном GitHub-репозитории.
- Postgres используется для Workflow runtime, а не как замена vault.
- Если `workflow.workflow_runs` и `workflow.workflow_hooks` отсутствуют, бот не сможет нормально отвечать.
- Если Telegram poller активен, но бот молчит, сначала смотреть `iva.service`, потому что сообщение может доходить до Iva и падать уже внутри Workflow.
