#!/usr/bin/env node
// Durable daily Google Calendar agenda. It lives outside the Iva release so an
// upstream update cannot replace it with an incompatible in-tree script.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const TIME_ZONE = process.env.ASSISTANT_TIMEZONE || "Europe/Minsk";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[char]));
}

function zonedParts(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  return Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
}

function dateString(parts) {
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function tomorrow(parts) {
  const date = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1));
  return {
    year: String(date.getUTCFullYear()),
    month: String(date.getUTCMonth() + 1).padStart(2, "0"),
    day: String(date.getUTCDate()).padStart(2, "0"),
  };
}

function formatDay(date) {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: TIME_ZONE,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(date);
}

function formatTime(value) {
  if (!value) return "весь день";
  const date = new Date(value);
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

function gwsEvents(now) {
  const today = zonedParts(now);
  const offset = "+03:00"; // Europe/Minsk has a permanent UTC+3 offset.
  const params = JSON.stringify({
    calendarId: "primary",
    timeMin: `${dateString(today)}T00:00:00${offset}`,
    timeMax: `${dateString(tomorrow(today))}T00:00:00${offset}`,
    singleEvents: true,
    orderBy: "startTime",
    maxResults: 100,
  });
  const gws = realpathSync(join(dirname(process.execPath), "gws"));
  const output = execFileSync(process.execPath, [gws, "calendar", "events", "list", "--params", params], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH || "/usr/local/bin:/usr/bin:/bin"}` },
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return JSON.parse(output);
}

async function sendTelegram(text) {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = String(
    process.env.TELEGRAM_DIGEST_CHAT_ID ||
    process.env.TELEGRAM_ALLOWED_USER_IDS?.split(/[\s,]+/)[0] ||
    "",
  ).trim();
  if (!token || !chatId) throw new Error("Telegram token or notification chat is not configured");
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) throw new Error(`Telegram send failed: ${result?.description || response.status}`);
}

const now = new Date();
const calendar = gwsEvents(now);
const events = (calendar.items || []).filter((event) => event?.status !== "cancelled");
const lines = events.map((event) => {
  const start = event?.start?.dateTime;
  const allDay = event?.start?.date;
  return `• <b>${escapeHtml(formatTime(start))}</b> ${escapeHtml(event?.summary || "Событие без названия")}${allDay ? " (весь день)" : ""}`;
});
const heading = `📅 <b>Календарь на ${escapeHtml(formatDay(now))}</b>`;
const message = lines.length ? `${heading}\n\n${lines.join("\n")}` : `${heading}\n\nСобытий нет.`;

await sendTelegram(message);
console.log(`calendar-reminders: daily agenda sent (${events.length} events)`);
