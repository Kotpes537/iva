// Deterministic HH.ru / rabota.by monitor.
// It reads only official Gmail alerts, parses them locally and posts a report.
// No Eve session, browser, model, or vacancy-site requests are involved.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HH_CHECK_LIMITS,
  classifyVacancy,
  dedupeVacancies,
  isAllowedSender,
  markFailure,
  markSuccess,
  parseState,
  parseVacancies,
  serializeState,
  vacancyKey,
  type HhState,
  type Vacancy,
} from "./lib/hh-check-lib.ts";
import { sendTelegramHtml } from "./lib/telegram-send.ts";
import { writeVacancyWorkbook } from "./lib/hh-report-xlsx.ts";

const execFileAsync = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = process.env.ASSISTANT_DATA_DIR ?? join(ROOT, "data");
const STATE_FILE = join(DATA_DIR, "hh-check-state.json");
const BOT = process.env.TELEGRAM_BOT_TOKEN;
const CHAT = process.env.TELEGRAM_DIGEST_CHAT_ID;
const GWS = join(dirname(process.execPath), "gws");
const LOOKBACK_QUERY = "newer_than:2d (from:hh.ru OR from:rabota.by)";
const DRY_RUN = process.env.HH_CHECK_DRY_RUN === "1";
const REPLAY = process.env.HH_CHECK_REPLAY === "1";
const MESSAGE_LIMIT_PER_GROUP = 10;

type Header = { name?: unknown; value?: unknown };
type MimePart = {
  mimeType?: unknown;
  headers?: unknown;
  body?: { data?: unknown } | null;
  parts?: unknown;
};
type GmailMessage = {
  id?: unknown;
  payload?: MimePart | null;
};

function atomicState(state: HhState) {
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  const temporary = `${STATE_FILE}.tmp-${process.pid}`;
  writeFileSync(temporary, serializeState(state), { mode: 0o600 });
  renameSync(temporary, STATE_FILE);
}

function loadState(): HhState {
  try {
    return parseState(readFileSync(STATE_FILE, "utf8"));
  } catch {
    return parseState("");
  }
}

function escapeMarkdownLabel(text: string): string {
  return text.replace(/[\\[\]]/g, "\\$&");
}

async function sendTelegramDocument(bot: string, chat: string, file: string) {
  const form = new FormData();
  form.set("chat_id", chat);
  form.set("caption", "Отобранные вакансии в Excel.");
  form.set(
    "document",
    new Blob([readFileSync(file)], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    "hh-rabota-vacancies.xlsx",
  );
  const response = await fetch(`https://api.telegram.org/bot${bot}/sendDocument`, {
    method: "POST",
    body: form,
  });
  if (!response.ok) throw new Error(`Telegram Excel upload failed: ${response.status}`);
}

function humanReport(
  now: Date,
  mails: number,
  total: number,
  strong: readonly Vacancy[],
  adjacent: readonly Vacancy[],
): string {
  const date = now.toLocaleDateString("ru-RU", { timeZone: "Europe/Minsk" });
  const relevant = strong.length + adjacent.length;
  const lines = [
    `**HH.ru / rabota.by - ${date}**`,
    `Новых писем: ${mails}. Вакансий в подборках: ${total}. По профилю: ${relevant}.`,
  ];
  const addGroup = (heading: string, entries: readonly Vacancy[]) => {
    if (!entries.length) return;
    lines.push("", heading);
    for (const vacancy of entries.slice(0, MESSAGE_LIMIT_PER_GROUP)) {
      const where = [vacancy.company, vacancy.city].filter(Boolean).join(", ");
      lines.push(`- [${escapeMarkdownLabel(vacancy.title)}](${vacancy.url})${where ? ` | ${escapeMarkdownLabel(where)}` : ""}`);
    }
    if (entries.length > MESSAGE_LIMIT_PER_GROUP)
      lines.push(`- ещё ${entries.length - MESSAGE_LIMIT_PER_GROUP} отобрано, но не показываю, чтобы не засорять чат.`);
  };
  addGroup("🔥 **Сильное совпадение**", strong);
  addGroup("👀 **Перспективные смежные**", adjacent);
  if (!relevant) lines.push("", "Подходящих позиций в новых подборках нет. Нерелевантный шум не отправляю.");
  const filtered = total - relevant;
  if (filtered > 0) lines.push("", `Отсечено как нерелевантное: ${filtered}.`);
  return lines.join("\n");
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? value as Record<string, unknown>
    : {};
}

async function gwsJson(args: string[]): Promise<unknown> {
  const { stdout } = await execFileAsync(
    process.execPath,
    [GWS, ...args],
    { timeout: 30_000, maxBuffer: 2 * 1024 * 1024 },
  );
  return JSON.parse(stdout);
}

function base64UrlToText(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  try {
    return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64")
      .toString("utf8");
  } catch {
    return "";
  }
}

function header(part: MimePart | null | undefined, name: string): string {
  const headers = Array.isArray(part?.headers) ? part.headers as Header[] : [];
  return String(
    headers.find((entry) => String(entry.name).toLowerCase() === name.toLowerCase())
      ?.value ?? "",
  );
}

function messageBodies(part: MimePart | null | undefined): { html: string; text: string } {
  const html: string[] = [];
  const text: string[] = [];
  const visit = (candidate: MimePart | null | undefined) => {
    if (!candidate) return;
    const data = base64UrlToText(candidate.body?.data);
    if (candidate.mimeType === "text/html" && data) html.push(data);
    if (candidate.mimeType === "text/plain" && data) text.push(data);
    if (Array.isArray(candidate.parts)) {
      for (const child of candidate.parts) {
        if (child !== null && typeof child === "object") visit(child as MimePart);
      }
    }
  };
  visit(part);
  return { html: html.join("\n"), text: text.join("\n") };
}

function senderDomain(from: string): "hh.ru" | "rabota.by" | null {
  const host = from.match(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+)/)?.[1]?.toLowerCase();
  if (!host) return null;
  if (host === "hh.ru" || host.endsWith(".hh.ru")) return "hh.ru";
  if (host === "rabota.by" || host.endsWith(".rabota.by")) return "rabota.by";
  return null;
}

async function listMessageIds(): Promise<string[]> {
  const response = record(await gwsJson([
    "gmail", "users", "messages", "list",
    "--params", JSON.stringify({
      userId: "me",
      q: LOOKBACK_QUERY,
      maxResults: HH_CHECK_LIMITS.maxMails,
    }),
  ]));
  const messages = Array.isArray(response.messages) ? response.messages : [];
  return messages
    .map((item) => record(item).id)
    .filter((id): id is string => typeof id === "string" && id.length > 0)
    .slice(0, HH_CHECK_LIMITS.maxMails);
}

async function getMessage(id: string): Promise<GmailMessage> {
  return await gwsJson([
    "gmail", "users", "messages", "get",
    "--params", JSON.stringify({ userId: "me", id, format: "full" }),
  ]) as GmailMessage;
}

function extractVacancies(message: GmailMessage): Vacancy[] {
  const payload = message.payload ?? undefined;
  const from = header(payload, "from");
  if (!isAllowedSender(from)) return [];
  const source = senderDomain(from);
  if (!source) return [];
  const bodies = messageBodies(payload);
  // The provider's alert templates are HTML. Plain-text-only mail stays harmlessly empty.
  return bodies.html ? parseVacancies(bodies.html, source) : [];
}

async function run() {
  if (!BOT || !CHAT) throw new Error("TELEGRAM_BOT_TOKEN and TELEGRAM_DIGEST_CHAT_ID are required");
  const state = loadState();
  const now = new Date();
  try {
    const allIds = await listMessageIds();
    const processed = new Set(state.processedIds);
    const freshIds = REPLAY ? allIds : allIds.filter((id) => !processed.has(id));
    if (freshIds.length === 0) {
      if (!DRY_RUN) {
        const date = now.toLocaleDateString("ru-RU", { timeZone: "Europe/Minsk" });
        const delivered = await sendTelegramHtml(
          BOT,
          CHAT,
          `**HH.ru / rabota.by - ${date}**\nНовых вакансий нет.`,
          { retryTransient: true },
        );
        if (!delivered.ok) throw new Error(`Telegram status failed: ${delivered.error}`);
      }
      atomicState(markSuccess(state, [], [], now.toISOString()));
      console.log("hh-check: no new alert emails");
      return;
    }

    const messages: GmailMessage[] = [];
    const handledIds: string[] = [];
    for (const id of freshIds) {
      try {
        messages.push(await getMessage(id));
        handledIds.push(id);
      } catch (error) {
        // One temporarily unavailable mail must not block the whole report.
        console.error(`hh-check: could not read Gmail message ${id}:`, error);
      }
    }
    if (handledIds.length === 0)
      throw new Error("hh-check: no fresh Gmail messages could be read");
    const previousVacancies = new Set(REPLAY ? [] : state.processedVacancyKeys);
    const extracted = messages.flatMap(extractVacancies);
    const vacancies = dedupeVacancies(extracted).filter(
      (vacancy) => !previousVacancies.has(vacancyKey(vacancy)),
    );
    const strong: Vacancy[] = [];
    const adjacent: Vacancy[] = [];
    for (const vacancy of vacancies) {
      const fit = classifyVacancy(vacancy);
      if (fit === "strong") strong.push(vacancy);
      if (fit === "adjacent") adjacent.push(vacancy);
    }
    const relevantVacancies = [...strong, ...adjacent];
    const report = humanReport(now, handledIds.length, vacancies.length, strong, adjacent);
    if (DRY_RUN) {
      console.log(`hh-check dry run: fresh=${handledIds.length} total=${vacancies.length} relevant=${relevantVacancies.length}`);
      return;
    }
    if (relevantVacancies.length) {
      const workbook = await writeVacancyWorkbook({
        directory: join(DATA_DIR, "hh-reports"),
        now,
        strong,
        adjacent,
      });
      await sendTelegramDocument(BOT, CHAT, workbook);
    }
    const delivered = await sendTelegramHtml(BOT, CHAT, report, { retryTransient: true });
    if (!delivered.ok) throw new Error(`Telegram report failed: ${delivered.error}`);

    atomicState(markSuccess(
      state,
      handledIds,
      vacancies.map(vacancyKey),
      now.toISOString(),
    ));
    console.log(`hh-check: processed=${handledIds.length} total=${vacancies.length} relevant=${relevantVacancies.length}`);
  } catch (error) {
    atomicState(markFailure(state, now.toISOString()));
    throw error;
  }
}

await run();
