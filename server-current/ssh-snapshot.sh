#!/usr/bin/env bash
set -euo pipefail

project=/root/iva
snapshot=/root/iva-config-snapshot
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

cd "$project"
mkdir -p "$stage"/{config/systemd,custom/agent/tools,custom/agent/channels,custom/agent/connections,custom/scripts/reminders,custom/deploy,metadata}

while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    \#*|'') printf '%s\n' "$line" ;;
    *=*)
      key=${line%%=*}
      upper=$(printf '%s' "$key" | tr '[:lower:]' '[:upper:]')
      case "$upper" in
        *KEY*|*TOKEN*|*SECRET*|*PASSWORD*|*SESSION*|*API_HASH*|*POSTGRES_URL*|*DATABASE_URL*|*AUTH*)
          printf '%s=<redacted>\n' "$key" ;;
        *) printf '%s\n' "$line" ;;
      esac ;;
    *) printf '%s\n' "$line" ;;
  esac
done < .env > "$stage/config/env.sanitized"

cp .env.example package.json package-lock.json "$stage/custom/"
cp agent/provider.ts agent/instructions.md "$stage/custom/agent/"
for file in agent/tools/memory_search.ts agent/tools/documents.ts agent/tools/reminders.ts; do
  if [ -f "$file" ]; then
    cp "$file" "$stage/custom/$file"
  fi
done
cp agent/channels/telegram.ts "$stage/custom/agent/channels/"
cp scripts/telegram-poll.mjs "$stage/custom/scripts/"
for file in scripts/reminders/store.mjs scripts/reminders/store.d.mts scripts/reminders/dispatch.mjs scripts/remind-send.ts; do
  if [ -f "$file" ]; then
    cp "$file" "$stage/custom/$file"
  fi
done
for file in deploy/iva-reminders.service deploy/iva-reminders.timer; do
  if [ -f "$file" ]; then
    cp "$file" "$stage/custom/$file"
  fi
done
if [ -f agent/connections/telegram.ts ]; then
  cp agent/connections/telegram.ts "$stage/custom/agent/connections/"
fi
for file in scripts/telegram-mcp-guard.py scripts/telegram-mcp-http.py scripts/telegram-mcp-setup.mjs; do
  if [ -f "$file" ]; then
    cp "$file" "$stage/custom/scripts/"
  fi
done
find /root/.config/systemd/user -maxdepth 1 -type f \( -name 'iva*.service' -o -name 'iva*.timer' \) -exec cp {} "$stage/config/systemd/" \;

git rev-parse HEAD > "$stage/metadata/source-commit.txt"
git remote -v > "$stage/metadata/source-remote.txt"
/root/.nvm/versions/node/v24.17.0/bin/node --version > "$stage/metadata/node-version.txt"
cat > "$stage/README.md" <<'EOF'
# Iva configuration snapshot

Private backup of Iva configuration and local customisations. It intentionally excludes:
- vault and all Telegram history
- .env secrets, API keys, passwords, bot tokens and Telegram sessions
- data/, databases, logs, node_modules/ and build output

config/env.sanitized preserves non-secret settings only. Restore requires recreating all redacted secrets from the original providers.
EOF
find "$stage" -type f -print0 | sort -z | xargs -0 sha256sum > "$stage/metadata/SHA256SUMS"

mkdir -p "$snapshot"
if [ ! -d "$snapshot/.git" ]; then
  git -C "$snapshot" init -q
fi
find "$snapshot" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
cp -a "$stage"/. "$snapshot"/

cd "$snapshot"
git add -A
if ! git diff --cached --quiet; then
  git -c user.name='Iva backup' -c user.email='iva-backup@localhost' commit -m 'Iva configuration snapshot'
fi

if ! git remote get-url origin >/dev/null 2>&1; then
  if gh repo view Kotpes537/iva-config >/dev/null 2>&1; then
    git remote add origin https://github.com/Kotpes537/iva-config.git
    git push -u origin HEAD
  else
    gh repo create Kotpes537/iva-config --private --source=. --remote=origin --push
  fi
else
  git push origin HEAD
fi
