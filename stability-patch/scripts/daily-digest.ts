// VPS cron-runner: asks the agent for a morning digest and sends it to Telegram.
// Launched from system cron (see README/implementation-notes).
//
//   0 5 * * *  cd /srv/assistant && node --env-file=.env scripts/daily-digest.ts >> /var/log/assistant-cron.log 2>&1
//
// Requires: a running agent (eve start) and the TELEGRAM_BOT_TOKEN, TELEGRAM_DIGEST_CHAT_ID variables.
import { Client } from "eve/client";
import { tr } from "#lib/i18n.ts";
import { writtenInLanguage } from "./lib/notice-policy.ts";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { sendTelegramHtml } from "./lib/telegram-send.ts";
import {
  cancelTurnQuietly,
  resolveTurnTimeoutMs,
  withTurnTimeout,
} from "./lib/rollup-turn.ts";

const PORT = process.env.IVA_PORT ?? "8723";
const HOST = process.env.ASSISTANT_HOST ?? `http://127.0.0.1:${PORT}`;
const BOT = process.env.TELEGRAM_BOT_TOKEN;
const CHAT = process.env.TELEGRAM_DIGEST_CHAT_ID;
const BEARER = process.env.ASSISTANT_BEARER; // needed if the eve channel in prod requires auth
const ROOT = resolve(import.meta.dirname, "..");
const DATA_DIR = process.env.ASSISTANT_DATA_DIR ?? join(ROOT, "data");
const TURN_TIMEOUT_MS = resolveTurnTimeoutMs(
  process.env.SCHEDULED_TURN_TIMEOUT_MS,
  { warn: (message) => console.error(`daily-digest: ${message}`) },
);

function hasRecentInteractiveTurn(): boolean {
  const statusDir = join(DATA_DIR, "run-status.d");
  try {
    for (const file of readdirSync(statusDir)) {
      if (!file.endsWith(".json")) continue;
      const status = JSON.parse(readFileSync(join(statusDir, file), "utf8"));
      if (status?.status !== "running") continue;
      const updatedAt = Number(status?.updatedAt ?? status?.ingressAt ?? 0);
      if (Number.isFinite(updatedAt) && Date.now() - updatedAt < 10 * 60_000)
        return true;
    }
  } catch {
    // No status directory means there is no known interactive turn.
  }
  return false;
}

type TaskCandidate = { text: string; source: string };
function isTaskCandidate(item: unknown): item is TaskCandidate {
  return typeof item === "object" && item !== null &&
    typeof (item as TaskCandidate).text === "string" && typeof (item as TaskCandidate).source === "string";
}

function lastSyncCandidates() {
  try {
    const state = JSON.parse(readFileSync(join(DATA_DIR, "telegram-sync-status.json"), "utf8"));
    if (!Array.isArray(state.taskCandidates)) return [];
    const candidates: unknown[] = state.taskCandidates;
    return candidates
      .filter(isTaskCandidate)
      .slice(0, 5)
      .map((item) => ({ text: item.text.slice(0, 400), source: item.source.slice(0, 120) }));
  } catch {
    return [];
  }
}

function googleCalendarToday(): string {
  try {
    const gws = join(dirname(process.execPath), "gws");
    const raw = execFileSync(process.execPath, [gws, "calendar", "+agenda", "--today", "--format", "json"], {
      timeout: 15_000, stdio: ["ignore", "pipe", "pipe"],
    }).toString();
    const data = JSON.parse(raw);
    if (!data.events?.length) return "";
    const lines = data.events.slice(0, 8).map((e: any) => {
      const summary = e.summary ?? "Без названия";
      const start = e.start?.dateTime ?? e.start?.date ?? "";
      const time = start ? new Date(start).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: process.env.ASSISTANT_TIMEZONE ?? "Europe/Minsk" }) : "";
      return time ? `- ${time} — ${summary}` : `- ${summary}`;
    });
    return lines.length ? "Сегодня в календаре:\n" + lines.join("\n") : "";
  } catch (e) {
    console.error("gws calendar failed:", (e as Error).message);
    return "";
  }
}

// Погода по Минску на сегодня через Open-Meteo (без ключа). WMO weathercode → русское описание.
const WMO: Record<number, string> = {
  0: "ясно", 1: "преимущественно ясно", 2: "переменная облачность", 3: "пасмурно",
  45: "туман", 48: "туман с изморозью",
  51: "морось", 53: "морось", 55: "морось", 56: "ледяная морось", 57: "ледяная морось",
  61: "небольшой дождь", 63: "дождь", 65: "сильный дождь", 66: "ледяной дождь", 67: "ледяной дождь",
  71: "небольшой снег", 73: "снег", 75: "сильный снег", 77: "снежная крупа",
  80: "ливень", 81: "ливень", 82: "сильный ливень",
  85: "снегопад", 86: "сильный снегопад",
  95: "гроза", 96: "гроза с градом", 99: "гроза с сильным градом",
};

async function weatherMinsk(): Promise<string> {
  try {
    // Минск: 53.9, 27.5667. daily-прогноз на сегодня.
    const url = "https://api.open-meteo.com/v1/forecast" +
      "?latitude=53.9&longitude=27.5667" +
      "&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weathercode" +
      "&timezone=Europe%2FMinsk&forecast_days=1";
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return "";
    const data: any = await res.json();
    const day = data?.daily;
    if (!day || !Array.isArray(day.time) || day.time.length === 0) return "";
    const tMax = day.temperature_2m_max?.[0];
    const tMin = day.temperature_2m_min?.[0];
    const precip = day.precipitation_sum?.[0] ?? 0;
    const code = day.weathercode?.[0];
    const desc = code !== undefined ? (WMO[code] ?? `код ${code}`) : "";
    const parts = [`Погода в Минске сегодня: ${desc}`];
    if (tMax !== undefined && tMin !== undefined) parts.push(`${Math.round(tMin)}…+${Math.round(tMax)}°C`);
    parts.push(precip > 0 ? `осадки ${precip} мм` : "без осадков");
    return "🌤 " + parts.join(", ");
  } catch (e) {
    console.error("weather failed:", (e as Error).message);
    return "";
  }
}

if (!BOT || !CHAT) {
  console.error("TELEGRAM_BOT_TOKEN and TELEGRAM_DIGEST_CHAT_ID are required");
  process.exit(1);
}

const client = new Client({
  host: HOST,
  ...(BEARER ? { auth: { bearer: async () => BEARER } } : {}),
});

if (hasRecentInteractiveTurn()) {
  console.log("daily-digest: skipped because a Telegram turn is active");
  process.exit(0);
}

const session = client.session();
const calendarBlock = googleCalendarToday();
const weatherBlock = await weatherMinsk();
let responseSessionId: string | undefined;
try {
  const result = await withTurnTimeout(
    async () => {
      const response = await session.send(
        "Load the morning-digest skill and build the morning digest for my tasks. " +
        `Return the digest ${writtenInLanguage(tr)}. ` +
        "Use this structured list of task candidates from the last nightly chat sync. " +
        "Only if the list is non-empty, show a compact section named 'Кандидаты задач': one bullet per candidate with its source and a note that each requires confirmation. " +
        "Never create or change a task from candidates. Do not mention chat summaries, new messages, sync status, or chats with no candidates. " +
        "do not call the Telegram userbot, do not read more chats, and do not invent updates.\n\n" +
        (weatherBlock ? weatherBlock + "\n\nInclude the weather line above as-is in the digest, right after the greeting.\n\n" : "") +
        (calendarBlock ? calendarBlock + "\n\nInclude the calendar section above as-is in the digest, right after the weather.\n\n" : "") +
        "Task candidates: " + JSON.stringify(lastSyncCandidates()) + "\n\n" +
        "Return only the finished digest text, no preamble.",
      );
      responseSessionId = response.sessionId;
      return await response.result();
    },
    { timeoutMs: TURN_TIMEOUT_MS, label: "morning-digest" },
  );

  if (result.status === "failed" || !result.message) {
    console.error("Agent did not return a digest:", result.status);
    process.exit(1);
  }

  // The markdown → Telegram-HTML conversion + self-heal live in a shared helper.
  const r = await sendTelegramHtml(BOT, CHAT, result.message, {
    trace: { session: responseSessionId, source: "digest" },
  });
  if (!r.ok) {
    console.error("digest: Telegram send failed:", r.error);
    process.exit(1);
  }
  console.log("Digest sent to Telegram.");
} catch (error) {
  if ((error as { code?: string }).code === "ROLLUP_TURN_TIMEOUT")
    await cancelTurnQuietly(session);
  throw error;
}
