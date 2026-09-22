# Iva: handoff for another PC

Updated: 2026-08-12

## Verified production snapshot

- Source repository: `https://github.com/Kotpes537/iva.git`
- Working branch: `codex/stage-v0314`
- Current server source commits: `d2bed65`, `64bf075`, `24b21c3` (Gemini and DeepSeek provider support)
- Iva release line: `0.3.14`
- VPS project directory: `/root/iva`
- Runtime user: `root`
- OS: Ubuntu 24.04
- Time zone: `Europe/Minsk`
- Iva local HTTP address: `127.0.0.1:8723`; a public domain and HTTPS are not needed
- Model provider: DeepSeek (`deepseek-v4-flash`)
- Additional provider: Google Gemini is configured and selectable from `/menu`; the native Google AI SDK is used for tool calls and `thought_signature` preservation. The current selected model is stored in the local-only full handoff.
- Workflow storage: PostgreSQL (`@workflow/world-postgres`)
- Search: Tavily

## VPS access

- Server IP: `89.208.96.210`
- SSH user: `root`
- SSH port: `22`
- SSH private key on the current Windows PC: `C:\Users\user\.ssh\iva_codex_20260711`

Connect from PowerShell:

```powershell
ssh -i "$env:USERPROFILE\.ssh\iva_codex_20260711" root@89.208.96.210
```

After connecting:

```bash
cd /root/iva
```

Do not store the root password, private SSH key, API keys, bot token, OAuth
tokens or Telegram session in this handoff. If the private key is unavailable
on another PC, create a new key there and add only its public key to the VPS.
The root password must be transferred separately through a password manager or
another secure channel, never through GitHub or ordinary Telegram messages.

At the time of this handoff, these services are active:

```text
iva.service
iva-telegram-poll.service
iva-telegram-userbot.service
```

## Architecture and important behavior

### Telegram bot

The public Telegram bot uses long polling and forwards messages locally to Iva.
Only the Telegram IDs already configured in `.env` may receive answers. Do not
replace the allowlist when making unrelated changes.

### Personal Telegram userbot

The optional personal-account connector is a localhost-only MCP proxy based on
Telethon. It is intentionally **read-only** and owns the only Telethon session.

- Service: `iva-telegram-userbot.service`
- MCP endpoint: `http://127.0.0.1:8724/mcp`
- Access is restricted by the server-side `TELEGRAM_MCP_ALLOWED_CHAT_IDS` allowlist.
- Do not add write/send tools or inspect HTTP request bodies in middleware.
- Do not open the Telegram session with a second process; this corrupts or locks
  the session.
- Normal chat review is bounded: at most two explicitly named chats, no more
  than 30 recent messages each, five short bullets per chat, no pagination.

### Large Telegram files

Bot API download limits are bypassed only through the personal userbot. The
custom MCP tool `download_media_to_vault` was added in commit `46e2e96`.

- It downloads media only from an allowlisted chat and a known `message_id`.
- It never sends or changes Telegram messages.
- Files are streamed to `/root/iva/vault/telegram-media`.
- Default limit: 2 GiB; the tool also stops when disk-space protection triggers.
- Do not pass downloaded binary files wholesale into the model context. Read or
  transcribe them with the relevant document/audio workflow after download.

### Memory and vault

The vault is layered Markdown memory: daily logs, summaries, cards and CORE.
The daily, doctor, weekly, monthly and yearly timers are enabled. The vault has
a separate private GitHub backup, but it must never be committed to the source
repository.

The 2 GiB VPS can run out of memory if Iva is asked to review large chat
histories or to run recursive searches. Keep reviews bounded. If the workflow
queue becomes stuck or Iva reaches the Node heap limit, archive the stale
`.eve/.workflow-data` runtime directory rather than deleting vault, `.env`,
Telegram sessions or PostgreSQL data.

### Scheduled operations

- Work-chat sync runs at 05:00. It reads the configured allowlist (currently 13
  chats, with AI Assist excluded), keeps separate watermarks and writes a short
  status file for the digest.
- Morning digest runs at 08:30. It uses tasks and the last completed work-chat
  sync; it does not make new userbot reads.
- Overdue-task alert runs at 08:35. It sends at most one alert per task per day,
  and only for tasks with an exact `dueAt` ISO timestamp. Free-form due labels
  are deliberately not guessed.
- Nightly sync may surface up to five task candidates from explicit action items.
  Candidates require user confirmation and are never added to `/tasks`
  automatically.

## What must not be transferred through Git or ordinary chat

Do not copy or commit any of the following:

- `.env` and all API keys, model keys, bot tokens and PostgreSQL URLs;
- `data/telegram-userbot.session`, session strings and MCP bearer token;
- `vault/`, Telegram history, downloaded media or user data;
- `.eve/`, `.workflow-data`, runtime lock files and service logs;
- private SSH keys and Codex/ChatGPT login state.

The new PC should use its own SSH key and its own Codex/ChatGPT sign-in. Add
only that new public key to the VPS; do not copy an existing private key.

## Starting on another PC

1. Install Git, Node.js 24 and Codex on the new PC.
2. Sign in to Codex/ChatGPT normally on that PC.
3. Create a separate SSH key there. Add its public part to the VPS before using
   SSH. Keep the private part only on the new PC.
4. Clone the source code:

```bash
git clone --branch codex/stage-v0314 https://github.com/Kotpes537/iva.git
cd iva
```

Before this step, make sure the server-only commits above were pushed to the
private `kotpes` remote. A clone cannot recover unpushed commits.

5. Install and validate local development dependencies:

```bash
npm install
npm run typecheck
npm run build
```

6. For a local test, copy `.env.example` to `.env` and use separately issued
   development keys. Do not copy production `.env`, Telegram sessions or vault.

## Safe deployment of source changes

Run these commands in an SSH window on the VPS, as `root`, only after reviewing
the Git diff. They update source code and npm dependencies; they do not touch
the vault, data directory, database or `.env`.

```bash
cd /root/iva
git fetch kotpes
git checkout codex/stage-v0314
git pull --ff-only kotpes codex/stage-v0314
export PATH=/root/.nvm/versions/node/v24.18.0/bin:/usr/local/bin:/usr/bin:/bin
npm install
npm run typecheck
npm run build
systemctl --user restart iva.service iva-telegram-poll.service
```

If the change touches `services/telegram-userbot/` or the Telegram-userbot
skill, restart that service too:

```bash
systemctl --user restart iva-telegram-userbot.service
```

Confirm the deployment:

```bash
systemctl --user status iva.service iva-telegram-poll.service iva-telegram-userbot.service --no-pager -l
iva doctor
```

## Diagnostics

```bash
iva status
iva doctor
journalctl --user -u iva.service -n 100 --no-pager -l
journalctl --user -u iva-telegram-poll.service -n 100 --no-pager -l
journalctl --user -u iva-telegram-userbot.service -n 100 --no-pager -l
systemctl --user list-timers --all
free -h
```

## Existing backups on the VPS

- `/root/iva-backups/pre-five-features-20260801-133030`
- `/root/iva-backups/pre-large-telegram-files-20260801-151457`
- `/root/iva-backups/pre-audit-improvements-20260801-183232`

These backups may contain operational secrets and private data. They are for
server recovery only and are intentionally outside GitHub.

## Current known limits

- The userbot is beta software tied to a real Telegram account; preserve its
  read-only setting and narrow allowlist.
- Automatic full-history import is not implemented. Memory sync remains bounded
  and user-triggered.
- Gemini is available through the Google OpenAI-compatible endpoint. Gemini 3.x
  can reject tool-call history with HTTP 400 when `thought_signature` is lost;
  the production provider now uses the native Google AI SDK (`@ai-sdk/google`)
  to preserve those signatures. The OpenAI-compatible endpoint is retained only
  as historical context.
- A Markdown handoff is not a backup. Source recovery, vault recovery and
  secrets recovery are separate tasks.
