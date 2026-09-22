#!/usr/bin/env bash
set -euo pipefail

cd /root/iva
snapshot=/root/iva-config-snapshot
rm -rf "$snapshot"
mkdir -p "$snapshot"/{config/systemd,custom/agent/tools,custom/agent/connections,custom/scripts,metadata}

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
done < .env > "$snapshot/config/env.sanitized"

cp .env.example package.json package-lock.json "$snapshot/custom/"
cp agent/provider.ts "$snapshot/custom/agent/"
cp agent/tools/memory_search.ts "$snapshot/custom/agent/tools/"
cp agent/connections/telegram.ts "$snapshot/custom/agent/connections/"
cp scripts/telegram-mcp-guard.py scripts/telegram-mcp-http.py scripts/telegram-mcp-setup.mjs "$snapshot/custom/scripts/"
find /root/.config/systemd/user -maxdepth 1 -type f \( -name 'iva*.service' -o -name 'iva*.timer' \) -exec cp {} "$snapshot/config/systemd/" \;

git rev-parse HEAD > "$snapshot/metadata/source-commit.txt"
git remote -v > "$snapshot/metadata/source-remote.txt"
/root/.nvm/versions/node/v24.17.0/bin/node --version > "$snapshot/metadata/node-version.txt"
find "$snapshot" -type f -print0 | sort -z | xargs -0 sha256sum > "$snapshot/metadata/SHA256SUMS"

cat > "$snapshot/README.md" <<'EOF'
# Iva configuration snapshot

Private backup of Iva configuration and local customisations. It intentionally excludes:
- vault and all Telegram history
- .env secrets, API keys, passwords, bot tokens and Telegram sessions
- data/, databases, logs, node_modules/ and build output

config/env.sanitized preserves non-secret settings only. Restore requires recreating all redacted secrets from the original providers.
EOF

cd "$snapshot"
git init -q
git add .
git -c user.name='Iva backup' -c user.email='iva-backup@localhost' commit -qm 'Iva configuration snapshot'

if gh repo view Kotpes537/iva-config >/dev/null 2>&1; then
  git remote add origin https://github.com/Kotpes537/iva-config.git
  git branch -M main
  git push -u origin main
else
  gh repo create Kotpes537/iva-config --private --source=. --remote=origin --push
fi

printf 'snapshot_files='
find "$snapshot" -type f | wc -l
printf 'vault_or_data_files='
git ls-files | grep -E '(^|/)(vault|data)(/|$)|(^|/)\.env$' | wc -l
printf 'unredacted_sensitive_env_lines='
grep -E '^[A-Za-z0-9_]*(KEY|TOKEN|SECRET|PASSWORD|SESSION|API_HASH|POSTGRES_URL|DATABASE_URL|AUTH)[A-Za-z0-9_]*=' config/env.sanitized | grep -v '=<redacted>$' | wc -l
