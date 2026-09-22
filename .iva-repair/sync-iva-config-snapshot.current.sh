#!/usr/bin/env bash
set -euo pipefail

ROOT="${IVA_ROOT:-/root/iva/current}"
DATA_DIR="${ASSISTANT_DATA_DIR:-/root/iva/data}"
REPO_DIR="${IVA_CONFIG_REPO_DIR:-$DATA_DIR/iva-config-repo}"
REMOTE_URL="${IVA_CONFIG_REMOTE:-https://github.com/Kotpes537/iva-config.git}"
NODE="${IVA_NODE:-/root/.nvm/versions/node/v24.18.0/bin/node}"

if [[ ! -f "$ROOT/.env" || ! -x "$NODE" ]]; then
  echo "iva-config-snapshot: active release or Node runtime is unavailable" >&2
  exit 1
fi

mkdir -p "$DATA_DIR"
exec 9>"$DATA_DIR/iva-config-snapshot.lock"
flock -n 9 || exit 0
if [[ "$(gh repo view Kotpes537/iva-config --json isPrivate --jq .isPrivate)" != "true" ]]; then
  echo "iva-config-snapshot: refusing a non-private destination" >&2
  exit 1
fi

if [[ ! -d "$REPO_DIR/.git" ]]; then
  mkdir -p "$(dirname "$REPO_DIR")"
  git clone "$REMOTE_URL" "$REPO_DIR"
fi

case "$(git -C "$REPO_DIR" remote get-url origin)" in
  https://github.com/Kotpes537/iva-config.git|git@github.com:Kotpes537/iva-config.git) ;;
  *) echo "iva-config-snapshot: unexpected origin; refusing upload" >&2; exit 1 ;;
esac

git -C "$REPO_DIR" fetch origin master
git -C "$REPO_DIR" checkout master
git -C "$REPO_DIR" pull --ff-only origin master
git -C "$REPO_DIR" config user.name "Iva Snapshot"
git -C "$REPO_DIR" config user.email "iva-snapshot@localhost"

rm -rf "$REPO_DIR/config/systemd" "$REPO_DIR/custom" "$REPO_DIR/metadata"
mkdir -p "$REPO_DIR/config/systemd" "$REPO_DIR/custom" "$REPO_DIR/metadata"

ROOT="$ROOT" OUT="$REPO_DIR/config/env.sanitized" "$NODE" <<'NODE'
const fs = require("fs");
const safe = new Set([
  "AGENT_LANGUAGE", "MODEL_PROVIDER",
  "OLLAMA_MODEL", "OLLAMA_CONTEXT_WINDOW",
  "CODEX_MODEL", "CODEX_CONTEXT_WINDOW",
  "TELEGRAM_BOT_USERNAME", "DEEPGRAM_LANGUAGE", "SEARCH_PROVIDER",
  "ASSISTANT_TIMEZONE", "ASSISTANT_VAULT_DIR", "ASSISTANT_DATA_DIR",
  "IVA_PORT", "ASSISTANT_HOST", "TELEGRAM_IMAGE_MODE",
  "VISION_BASE_URL", "VISION_MODEL", "VISION_TIMEOUT_MS", "VISION_MAX_OUTPUT_TOKENS",
  "TELEGRAM_EXPOSED_TOOLS", "WORKFLOW_TARGET_WORLD",
  "WORKFLOW_POSTGRES_WORKER_CONCURRENCY", "WORKFLOW_POSTGRES_MAX_POOL_SIZE",
  "TELEGRAM_BOT_API_URL", "TELEGRAM_BOT_FILE_URL", "TELEGRAM_MCP_DISCOVERY_ONLY",
  "DEEPSEEK_MODEL", "DEEPSEEK_CONTEXT_WINDOW",
  "GEMINI_MODEL", "GEMINI_CONTEXT_WINDOW",
  "KIMI_MODEL", "KIMI_CONTEXT_WINDOW", "KIMI_BASE_URL", "KIMI_VISION_MODEL",
  "IVA_MEMORY_EVE_SCHEDULES", "IVA_MAX_TURN_MS", "SCHEDULED_TURN_TIMEOUT_MS",
  "TELEGRAM_SYNC_TURN_TIMEOUT_MS", "IVA_TELEGRAM_SYNC_MAX_ATTEMPTS",
  "IVA_TELEGRAM_SYNC_RETRY_DELAY_MS", "IVA_CLEAR_RUNNING_ON_CLEAN_STOP",
  "THINKING_EFFORT",
]);
const source = fs.readFileSync(`${process.env.ROOT}/.env`, "utf8");
const out = source.split(/\r?\n/).flatMap((line) => {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
  if (!match) return [];
  return [`${match[1]}=${safe.has(match[1]) ? match[2] : "<redacted>"}`];
});
fs.writeFileSync(process.env.OUT, `${out.join("\n")}\n`, { mode: 0o600 });
NODE

for unit in /root/.config/systemd/user/iva.service /root/.config/systemd/user/iva-*.service /root/.config/systemd/user/iva-*.timer; do
  [[ -f "$unit" ]] || continue
  cp -a "$unit" "$REPO_DIR/config/systemd/"
done
for dropin in /root/.config/systemd/user/iva*.service.d /root/.config/systemd/user/iva*.timer.d; do
  [[ -d "$dropin" ]] || continue
  cp -a "$dropin" "$REPO_DIR/config/systemd/"
done

files=(
  agent/channels/telegram.ts
  agent/agent.ts
  agent/provider.ts
  agent/lib/model-provider.ts
  agent/lib/codex-stream-response.ts
  agent/lib/telegram-acceptance.ts
  agent/tools/bash.ts
  agent/tools/grep.ts
  agent/tools/read_file.ts
  agent/tools/nearby-places.ts
  agent/lib/nearby-places.test.ts
  scripts/poller/queue.ts
  scripts/daily-digest.ts
  scripts/evening-check.ts
  scripts/hh-check.ts
  scripts/model-runtime-guard.mjs
  scripts/recover-runtime-on-failure.mjs
  scripts/recover-stalled-completions.mjs
  scripts/remind-send.ts
  scripts/lib/hh-check-lib.ts
  scripts/lib/hh-report-xlsx.ts
  scripts/lib/model-catalog.ts
  scripts/memory/telegram-sync.ts
  package.json
  package-lock.json
)
# Preserve changed source and tests, never the runtime data or local backups.
if git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  while IFS= read -r relative; do
    case "$relative" in
      agent/*.ts|agent/*.json|scripts/*.ts|scripts/*.mjs|services/*.py)
        files+=("$relative") ;;
    esac
  done < <(git -C "$ROOT" diff --name-only HEAD)
fi
files+=(
  scripts/maintenance/patch-eve-tool-budget.mjs
  scripts/maintenance/patch-eve-tool-budget.test.mjs
  scripts/maintenance/patch-eve-stream-cancel.mjs
  scripts/maintenance/eve-stream-cancel.test.mjs
  scripts/maintenance/recover-runtime-paths.test.mjs
  scripts/maintenance/stalled-completion-safety.test.mjs
  scripts/maintenance/repair-smoke.mjs
  scripts/maintenance/check-config-snapshot.mjs
  scripts/maintenance/check-config-snapshot.test.mjs
  scripts/tasks/overdue-tasks.mjs
  scripts/memory/rollup.ts
  scripts/memory/guarded-rollup.mjs
  scripts/memory/telegram-sync-batches.ts
  scripts/memory/telegram-sync-batches.test.ts
  scripts/telegram-sync-config.ts
  scripts/model-runtime-guard.test.ts
  scripts/lib/hh-check-lib.test.ts
  scripts/lib/hh-report-xlsx.test.ts
  services/telegram-userbot/test_nullable_tools.py
)
while IFS= read -r patch; do
  files+=("${patch#"$ROOT/"}")
done < <(find "$ROOT/patches" -maxdepth 1 -type f -name '*.patch' 2>/dev/null)
for relative in "${files[@]}"; do
  [[ -f "$ROOT/$relative" ]] || continue
  mkdir -p "$REPO_DIR/custom/$(dirname "$relative")"
  cp -a "$ROOT/$relative" "$REPO_DIR/custom/$relative"
done

if [[ -d "$DATA_DIR/custom/agent/skills/pohuy" ]]; then
  mkdir -p "$REPO_DIR/custom/agent/skills"
  cp -a "$DATA_DIR/custom/agent/skills/pohuy" "$REPO_DIR/custom/agent/skills/pohuy"
fi

# Durable integrations live outside the release tree so upstream updates cannot
# overwrite them. These files contain code only; credentials stay in ~/.config/gws.
for runtime_file in calendar-reminders.mjs run-calendar-reminders.sh model-runtime-guard.mjs recover-runtime-on-failure.mjs; do
  if [[ -f "$DATA_DIR/custom/$runtime_file" ]]; then
    mkdir -p "$REPO_DIR/custom/runtime"
    cp -a "$DATA_DIR/custom/$runtime_file" "$REPO_DIR/custom/runtime/$runtime_file"
  fi
done

# HH monitor is a standalone integration. Keep only its source and manifest;
# node_modules is rebuilt on the VPS and must never enter the private snapshot.
if [[ -d "$DATA_DIR/custom/hh-monitor" ]]; then
  mkdir -p "$REPO_DIR/custom/runtime/hh-monitor/lib"
  for runtime_file in hh-check.ts package.json lib/hh-check-lib.ts lib/hh-report-xlsx.ts lib/telegram-send.ts; do
    [[ -f "$DATA_DIR/custom/hh-monitor/$runtime_file" ]] || continue
    mkdir -p "$REPO_DIR/custom/runtime/hh-monitor/$(dirname "$runtime_file")"
    cp -a "$DATA_DIR/custom/hh-monitor/$runtime_file" "$REPO_DIR/custom/runtime/hh-monitor/$runtime_file"
  done
fi

# Restored scheduled jobs use a self-contained source tree. Copy code and
# import maps only: symlinked node_modules, credentials and runtime data stay
# on the VPS.
if [[ -d "$DATA_DIR/custom/runtime-src" ]]; then
  runtime_root="$DATA_DIR/custom/runtime-src"
  snapshot_root="$REPO_DIR/custom/runtime/runtime-src"
  mkdir -p "$snapshot_root"
  [[ -f "$runtime_root/package.json" ]] && cp -a "$runtime_root/package.json" "$snapshot_root/package.json"
  for runtime_dir in agent packages scripts; do
    [[ -d "$runtime_root/$runtime_dir" ]] || continue
    while IFS= read -r -d '' runtime_file; do
      relative="${runtime_file#"$runtime_root/"}"
      mkdir -p "$snapshot_root/$(dirname "$relative")"
      cp -a "$runtime_file" "$snapshot_root/$relative"
    done < <(find "$runtime_root/$runtime_dir" -type f \
      ! -name '*.test.ts' ! -name '*.test.mjs' ! -name '.env' \
      ! -name '*.pem' ! -name '*.key' -print0)
  done
fi

# AnythingLLM bridge contains application logic only. Its separate .env stays
# outside the snapshot because it contains the bridge and Eve credentials.
if [[ -f /root/iva/bridge/iva-bridge.mjs ]]; then
  mkdir -p "$REPO_DIR/custom/bridge"
  cp -a /root/iva/bridge/iva-bridge.mjs "$REPO_DIR/custom/bridge/iva-bridge.mjs"
fi

"$NODE" --version > "$REPO_DIR/metadata/node-version.txt"
readlink -f "$ROOT" > "$REPO_DIR/metadata/active-release.txt"
if ! git -C "$ROOT" rev-parse HEAD > "$REPO_DIR/metadata/active-source-commit.txt" 2>/dev/null; then
  basename "$(readlink -f "$ROOT")" > "$REPO_DIR/metadata/active-source-commit.txt"
fi
systemctl --user list-unit-files 'iva*' --no-legend --no-pager > "$REPO_DIR/metadata/systemd-unit-states.txt"
cp /root/sync-iva-config-snapshot.sh "$REPO_DIR/custom/sync-iva-config-snapshot.sh"
git -C /root/iva rev-parse HEAD > "$REPO_DIR/metadata/legacy-checkout-commit.txt" 2>/dev/null || true
git -C /root/iva config --get remote.origin.url > "$REPO_DIR/metadata/upstream-remote.txt" 2>/dev/null || true
(cd "$REPO_DIR" && find config custom metadata -type f ! -path metadata/SHA256SUMS -print0 | sort -z | xargs -0 sha256sum) > "$REPO_DIR/metadata/SHA256SUMS"

cat > "$REPO_DIR/README.md" <<'EOF'
# Iva configuration snapshot

Private backup of active Iva configuration and local customisations.

Excluded by design:
- vault and Telegram history;
- `.env` secrets, tokens, API keys, passwords and sessions;
- data, databases, logs, node modules and build output.

`config/env.sanitized` is generated by an explicit allowlist. Any setting not named
safe in the snapshot script is recorded as `<redacted>`.
EOF

git -C "$REPO_DIR" add config custom metadata README.md
check_script="$ROOT/scripts/maintenance/check-config-snapshot.mjs"
if [[ -f "$check_script" ]]; then
  "$NODE" "$check_script" "$REPO_DIR" "$ROOT"
else
  # Release layouts may retire the old Node checker. Keep the backup fail-closed:
  # no credential-shaped files and no unredacted assignment values may be staged.
  forbidden=$(find "$REPO_DIR" -type f \( -name '.env' -o -name '*.session' -o -name 'credentials.json' -o -name 'token.json' \) -print -quit)
  if [[ -n "$forbidden" ]]; then
    echo "iva-config-snapshot: forbidden credential file staged: $forbidden" >&2
    exit 1
  fi
  if grep -RInE '^[[:space:]]*[A-Z][A-Z0-9_]*(TOKEN|SECRET|API_KEY|PASSWORD|PRIVATE_KEY)[[:space:]]*=[[:space:]]*[^<[:space:]]' \
      "$REPO_DIR/config" "$REPO_DIR/custom"; then
    echo "iva-config-snapshot: unredacted credential-shaped assignment staged" >&2
    exit 1
  fi
fi
if [[ "${IVA_SNAPSHOT_STAGE_ONLY:-0}" == "1" ]]; then
  echo "iva-config-snapshot: staged for review; not committed or pushed"
  exit 0
fi
if git -C "$REPO_DIR" diff --cached --quiet; then
  echo "iva-config-snapshot: no changes"
  exit 0
fi
git -C "$REPO_DIR" commit -m "snapshot: active Iva configuration"
git -C "$REPO_DIR" push origin master
echo "iva-config-snapshot: pushed sanitized snapshot"
