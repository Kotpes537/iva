# IVA/R.I.V.E.R v0.2.3 install and repair notes

Дата: 2026-07-07  
Версия, для которой написан файл: IVA `0.2.3` из `smixs/iva`  
Целевой сервер: Ubuntu VPS, root-сессия, `/root/iva`, `systemd --user`

Этот файл не является универсальной инструкцией для любой версии IVA. Он фиксирует именно текущую рабочую конфигурацию проекта после ремонта:

- IVA стоит в `/root/iva`;
- провайдер: ChatGPT subscription backend через `MODEL_PROVIDER=codex`;
- PostgreSQL workflow runtime включен;
- Telegram long-polling работает;
- skill library лежит в `/root/iva/vault/skills/Anton_AI`;
- runtime-пути `/workspace/vault` и `/workspace/skills` должны существовать;
- в `/root/iva/agent/provider.ts` есть локальный patch под ChatGPT provider.

## 0. Главное правило безопасности

Все команды ниже относятся к VPS, а не к локальному Windows-проекту.

Перед реальной установкой, перезапуском сервисов, изменением `.env`, `provider.ts`, Postgres или запуском `iva update` нужно получить явный апрув пользователя.

Не печатать и не сохранять секреты из `/root/iva/.env` в чат, `AGENTS.md`, `PROJECT_CONTEXT.md`, `SOURCE_INDEX.md` или этот файл.

## 1. Что нужно до установки

Нужно иметь:

- доступ по SSH к VPS под `root`;
- Telegram bot token;
- данные/сессию/ключи, которые нужны IVA для `MODEL_PROVIDER=codex`;
- понимание, что серверные изменения могут остановить Telegram-бота на время ремонта;
- желательно 2 GB swap на маленьком VPS, потому что сборка и Postgres могут съесть память.

## 2. Вход на сервер и preflight

Зайти на VPS:

```bash
ssh root@SERVER_IP
```

Проверить, что мы действительно на VPS:

```bash
whoami
hostnamectl
pwd
```

Подготовить PATH:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

Если IVA уже стоит:

```bash
cd /root/iva
node -p "require('./package.json').version"
iva doctor
systemctl --user status iva.service iva-telegram-poll.service
```

Ожидаемая текущая версия этого проекта: `0.2.3`.

## 3. Базовая установка IVA v0.2.3

Если установка делается с нуля, базовый installer/репозиторий нужно брать из `smixs/iva`, но перед запуском обязательно проверить, что он ставит именно ожидаемую версию. Не запускать `curl | bash` вслепую.

Более безопасный шаблон:

```bash
cd /tmp
curl -fsSL https://raw.githubusercontent.com/smixs/iva/main/install.sh -o iva-install.sh
less iva-install.sh
bash iva-install.sh
```

После установки:

```bash
export PATH="$HOME/.local/bin:$PATH"
cd /root/iva
node -p "require('./package.json').version"
```

Если версия не `0.2.3`, остановиться и не продолжать правки как будто это та же сборка. В этом проекте зафиксирована именно рабочая связка `0.2.3` плюс локальные патчи.

## 4. Первичная настройка `.env`

Файл:

```bash
/root/iva/.env
```

Минимально важные настройки для текущей конфигурации:

```env
MODEL_PROVIDER=codex
```

Секреты, токены и session-данные добавлять только в `.env`. Не копировать их в документацию.

Если есть timezone:

```env
TZ=Europe/Moscow
```

Не использовать формат с квадратными скобками:

```env
TZ=[Europe/Moscow]
```

Такой формат уже ломал запуск ошибкой:

```text
RangeError: Invalid time zone specified: [Europe/Moscow]
```

## 5. Сервисы и persistence

Чтобы `systemd --user` сервисы root переживали выход из SSH:

```bash
loginctl enable-linger root
```

Проверка:

```bash
loginctl show-user root | grep Linger
```

Типовые сервисы:

```bash
systemctl --user status iva.service iva-telegram-poll.service
```

Перезапускать их только после апрува:

```bash
systemctl --user restart iva.service
systemctl --user restart iva-telegram-poll.service
```

Логи:

```bash
journalctl --user -u iva.service -f
journalctl --user -u iva-telegram-poll.service -f
```

## 6. Backup перед ремонтом

Перед любым серьезным ремонтом:

```bash
cd /root/iva
TS="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="/root/iva-backups/manual-$TS"
mkdir -p "$BACKUP_DIR"

cp .env "$BACKUP_DIR/.env.backup"
cp agent/provider.ts "$BACKUP_DIR/provider.ts.backup"
cp package.json "$BACKUP_DIR/package.json.backup"
cp package-lock.json "$BACKUP_DIR/package-lock.json.backup"
tar -czf "$BACKUP_DIR/vault.tgz" vault
echo "$BACKUP_DIR"
```

Если vault уже является git-репозиторием:

```bash
git -C /root/iva/vault add -A
git -C /root/iva/vault commit -m "Backup before IVA repair $TS"
git -C /root/iva/vault push
```

Текущий приватный backup repo: `antonnetkach/iva-vault`. Последний важный commit skill-router: `040b43a` (`Update Anton skill router`).

## 7. Postgres workflow runtime для этой версии

В рабочем состоянии проекта Postgres включен. Важная деталь: совместимой версией оказался:

```text
@workflow/world-postgres@5.0.0-beta.19
```

Если использовать другую beta-версию, она может не создать нужные workflow-таблицы.

### 7.1. Установить Postgres

```bash
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql postgresql-client
systemctl enable --now postgresql
systemctl is-active postgresql
```

На маленьком VPS сначала сделать swap:

```bash
swapon --show
fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
chmod 600 /swapfile
mkswap /swapfile
swapon /swapfile
grep -qE '^/swapfile\s' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
free -h
```

### 7.2. Создать базу и пользователя

```bash
PG_PASS="$(openssl rand -hex 24)"

sudo -u postgres psql -v ON_ERROR_STOP=1 -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname in ('iva_workflow','iva_workflow_probe');" || true
sudo -u postgres dropdb --if-exists iva_workflow_probe
sudo -u postgres dropdb --if-exists iva_workflow
sudo -u postgres dropuser --if-exists iva_workflow
sudo -u postgres createuser iva_workflow
sudo -u postgres createdb -O iva_workflow iva_workflow
sudo -u postgres psql -v ON_ERROR_STOP=1 -c "ALTER USER iva_workflow WITH PASSWORD '$PG_PASS';"

PG_URL="postgres://iva_workflow:${PG_PASS}@127.0.0.1:5432/iva_workflow"
```

Пароль не выводить в чат. Он должен жить только в `.env`.

### 7.3. Поставить совместимый runtime

```bash
cd /root/iva
npm install --save-exact @workflow/world-postgres@5.0.0-beta.19
```

В `.env` должны быть строки:

```env
WORKFLOW_TARGET_WORLD=@workflow/world-postgres
WORKFLOW_POSTGRES_URL=postgres://iva_workflow:REDACTED@127.0.0.1:5432/iva_workflow
DATABASE_URL=postgres://iva_workflow:REDACTED@127.0.0.1:5432/iva_workflow
POSTGRES_URL=postgres://iva_workflow:REDACTED@127.0.0.1:5432/iva_workflow
WORKFLOW_POSTGRES_WORKER_CONCURRENCY=4
WORKFLOW_POSTGRES_MAX_POOL_SIZE=8
```

### 7.4. Починить stale migrations и пересоздать workflow tables

Проблема из этого проекта: stale `workflow_drizzle` migrations могли создать впечатление, что миграции применены, хотя нужных workflow-таблиц не было.

Симптом:

```text
workflow.workflow_runs отсутствует
workflow.workflow_hooks отсутствует
```

Ремонт:

```bash
psql "$PG_URL" <<'SQL'
DROP SCHEMA IF EXISTS workflow CASCADE;
DROP SCHEMA IF EXISTS graphile_worker CASCADE;
DROP SCHEMA IF EXISTS graphile_worker_private CASCADE;
DROP SCHEMA IF EXISTS drizzle CASCADE;
DROP TABLE IF EXISTS public.__drizzle_migrations CASCADE;
SQL

WORKFLOW_POSTGRES_URL="$PG_URL" DATABASE_URL="$PG_URL" POSTGRES_URL="$PG_URL" ./node_modules/.bin/workflow-postgres-setup
```

Проверка:

```bash
psql "$PG_URL" -c "select to_regclass('workflow.workflow_runs') as runs, to_regclass('workflow.workflow_hooks') as hooks, to_regclass('graphile_worker._private_jobs') as jobs;"
```

Ожидаемо:

```text
workflow.workflow_runs
workflow.workflow_hooks
graphile_worker._private_jobs
```

## 8. `/workspace` paths для vault и skills

В этой IVA-сборке runtime искал skills и vault через `/workspace`. Поэтому нужны symlink-пути:

```bash
mkdir -p /workspace
ln -sfn /root/iva/vault /workspace/vault
ln -sfn /root/iva/vault/skills /workspace/skills
ls -la /workspace
```

Если их нет, бот может не видеть память или skills.

Типовой симптом:

```text
ENOENT
/workspace/skills/INDEX.txt
/workspace/vault
```

Проверка:

```bash
test -f /workspace/skills/INDEX.txt
test -f /workspace/skills/SKILL_ROUTER.md
test -d /workspace/skills/Anton_AI
```

## 9. User markdown skills

Источник на Windows:

```text
C:\Users\Anton Netkach\Desktop\ИИ
```

Установлено на VPS:

```text
/root/iva/vault/skills/Anton_AI
/workspace/skills/Anton_AI
```

Router files:

```text
/workspace/skills/INDEX.txt
/workspace/skills/SKILL_ROUTER.md
```

Что важно:

- эти skills являются обычными markdown-файлами;
- бот должен читать их через file access / `read_file`;
- он не должен утверждать, что они обязаны появиться в `Available skills` или загружаться через `load_skill`;
- `api_iva.txt` и `Установка IVA.txt` не копировать в skills: это operational/sensitive files.

Проверочный prompt для Telegram:

```text
Открой /workspace/skills/INDEX.txt и /workspace/skills/SKILL_ROUTER.md. Скажи, какие markdown skills ты видишь и как будешь выбирать их для research/prompt/CIM задач.
```

Хороший ответ: бот говорит, что это markdown library в `/workspace/skills/Anton_AI`, а не системный `load_skill`.

## 10. ChatGPT provider patch для `MODEL_PROVIDER=codex`

Критичный локальный patch:

```text
/root/iva/agent/provider.ts
```

Зачем нужен:

При ChatGPT subscription provider были ошибки из-за `store=false`, `previous_response_id` и ссылок на неперсистентные `msg_*` ids.

Ошибки, которые уже встречались:

```text
Item with id ... not found
Missing required parameter: input[5].id
Bad Request
```

Важно: попытка просто поставить `store=true` не является надежным исправлением. В этом проекте после `store=true` тоже был `Bad Request`.

Рабочая логика patch:

- оставить `store=false`;
- перед запросом удалить `previous_response_id`;
- из input убрать `item_reference`, которые ссылаются на неперсистентные `msg_*` ids;
- после изменения пересобрать IVA и проверить Telegram.

Ориентир по patch-логике в TypeScript:

```ts
request.store = false;
delete request.previous_response_id;

if (Array.isArray(request.input)) {
  request.input = request.input.filter((item) => {
    const referenceId =
      item?.type === "item_reference" ? item?.id ?? item?.item_id : undefined;

    return !(typeof referenceId === "string" && referenceId.startsWith("msg_"));
  });
}
```

Это не blind copy-paste patch. Перед применением нужно открыть актуальный `/root/iva/agent/provider.ts` и встроить эту логику в реальную структуру request object.

После patch:

```bash
cd /root/iva
npm run build
systemctl --user restart iva.service
systemctl --user restart iva-telegram-poll.service
```

Проверка:

```bash
iva doctor
journalctl --user -u iva.service -n 100 --no-pager
journalctl --user -u iva-telegram-poll.service -n 100 --no-pager
```

В Telegram:

```text
/new
```

Потом обычное сообщение. Ожидаемо: бот отвечает без `AI_APICallError`.

## 11. Rebuild and service restart

После изменения зависимостей, `.env` или `provider.ts`:

```bash
cd /root/iva
npm run build
systemctl --user daemon-reload
systemctl --user restart iva.service
sleep 10
systemctl --user restart iva-telegram-poll.service
sleep 5
```

Проверить:

```bash
iva doctor
systemctl --user --no-pager --full status iva.service iva-telegram-poll.service
```

Текущий сильный health signal из проекта:

```text
iva doctor: 14 ok · 0 warn · 0 fixed · 0 fail
Telegram replies work after /new and ordinary messages
```

## 12. Типовые ошибки и быстрые правки

### `iva: command not found`

Причина: в root-сессии нет `~/.local/bin` в PATH.

Правка:

```bash
export PATH="$HOME/.local/bin:$PATH"
which iva
iva doctor
```

### `RangeError: Invalid time zone specified: [Europe/Moscow]`

Причина: timezone записан с квадратными скобками.

Правка в `.env`:

```env
TZ=Europe/Moscow
```

### Сервисы падают после выхода из SSH

Причина: для root не включен linger.

Правка:

```bash
loginctl enable-linger root
loginctl show-user root | grep Linger
```

### Бот не видит skills или memory

Причина: нет `/workspace` symlinks.

Правка:

```bash
mkdir -p /workspace
ln -sfn /root/iva/vault /workspace/vault
ln -sfn /root/iva/vault/skills /workspace/skills
ls -la /workspace
```

### Postgres setup прошел, но workflow tables отсутствуют

Причина: stale migrations или несовместимая версия `@workflow/world-postgres`.

Правка:

```bash
cd /root/iva
npm install --save-exact @workflow/world-postgres@5.0.0-beta.19
```

Потом пересоздать schemas/tables как в разделе 7.4 и проверить `workflow.workflow_runs`, `workflow.workflow_hooks`, `graphile_worker._private_jobs`.

### ChatGPT provider возвращает `Item with id ... not found`

Причина: request ссылается на неперсистентные `msg_*` items при `store=false`.

Правка: patch `/root/iva/agent/provider.ts`, см. раздел 10.

### ChatGPT provider возвращает `Missing required parameter: input[5].id`

Причина: в input попал некорректный item/reference.

Правка: patch `/root/iva/agent/provider.ts`, см. раздел 10.

### После `iva update` все снова сломалось

Вероятная причина: update перезаписал локальный `provider.ts` patch или dependency pin.

Что делать:

```bash
cd /root/iva
node -p "require('./package.json').version"
npm ls @workflow/world-postgres
grep -n "previous_response_id\|item_reference\|store" agent/provider.ts
```

Если patch исчез, восстановить из backup или заново применить раздел 10.

## 13. Что нельзя делать без отдельного решения

Не делать автоматически:

- `iva update`;
- замену `provider.ts` из upstream без сравнения patch;
- пересоздание Postgres без backup;
- публикацию `.env`;
- копирование `api_iva.txt` и `Установка IVA.txt` в bot skills;
- утверждение, что bot skills обязаны быть в `Available skills`.

## 14. Финальная проверка после ремонта

Минимальный checklist:

```bash
export PATH="$HOME/.local/bin:$PATH"
cd /root/iva
node -p "require('./package.json').version"
iva doctor
systemctl --user --no-pager --full status iva.service iva-telegram-poll.service
psql "$PG_URL" -c "select to_regclass('workflow.workflow_runs') as runs, to_regclass('workflow.workflow_hooks') as hooks, to_regclass('graphile_worker._private_jobs') as jobs;"
test -f /workspace/skills/INDEX.txt
test -f /workspace/skills/SKILL_ROUTER.md
test -d /workspace/skills/Anton_AI
```

В Telegram:

```text
/new
Напиши короткий ответ и скажи, какие markdown skills доступны через /workspace/skills.
```

Ожидаемый результат:

- версия `0.2.3`;
- `iva doctor` без warn/fail;
- сервисы активны;
- workflow tables есть;
- Telegram отвечает;
- skills видны как markdown library;
- нет `AI_APICallError`.

## 15. Локальные источники проекта

Перед продолжением в новом Codex-чате читать:

```text
AGENTS.md
PROJECT_CONTEXT.md
SOURCE_INDEX.md
```

Для Postgres-ремонта есть локальный исторический helper:

```text
iva-enable-postgres-safe.sh
```

Его не надо запускать автоматически. Использовать как reference: там зафиксированы backup, `/workspace` links, swap, Postgres setup, version probing и проверки.
