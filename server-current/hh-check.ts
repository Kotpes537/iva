// VPS cron-runner: утренняя проверка почты HH на подборки вакансий (монитор вакансий).
// Агентский прогон по образцу scripts/evening-check.ts: сессия с агентом, агент сам
// читает Gmail через gws (CLI Google Workspace), ищет свежие письма от noreply@hh.ru
// с подборкой вакансий, разбирает и фильтрует по правилам монитора, возвращает отчёт,
// который уходит в Telegram. Скрапинг HH запрещён — только штатные уведомления.
//
// Запуск: разовый systemd-таймер (см. команду установки в чате).

import { Client } from "eve/client";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { unlinkSync, writeFileSync } from "node:fs";

const PORT = process.env.IVA_PORT ?? "8723";
const HOST = process.env.ASSISTANT_HOST ?? `http://127.0.0.1:${PORT}`;
const BOT = process.env.TELEGRAM_BOT_TOKEN;
const CHAT = process.env.TELEGRAM_DIGEST_CHAT_ID;
const BEARER = process.env.ASSISTANT_BEARER;
const ROOT = resolve(import.meta.dirname, "..");

if (!BOT || !CHAT) {
  console.error("TELEGRAM_BOT_TOKEN and TELEGRAM_DIGEST_CHAT_ID are required");
  process.exit(1);
}

const client = new Client({
  host: HOST,
  ...(BEARER ? { auth: { bearer: async () => BEARER } } : {}),
});

const PROMPT =
  "Ты работаешь в проекте /root/iva. Это корень проекта, не каталог vault. " +
  "Если нужно читать код, файл мониторинга находится в /root/iva/scripts/hh-check.ts; " +
  "никогда не ищи его по пути /root/iva/vault/scripts/hh-check.ts.\n\n" +
  "Утренняя проверка подборки вакансий HH (монитор вакансий, профиль CRM/лояльность).\n\n" +
    "Шаг 1. Проверь почту Gmail через CLI gws (bash):\n" +
    "  gws gmail users messages list --params '{\"userId\":\"me\",\"q\":\"newer_than:1d (from:(hh.ru) OR from:(rabota.by))\",\"maxResults\":50}'\n" +
    "  Посмотри subjects свежих писем (gws gmail users messages get c format=metadata).\n" +
    "  Ищи письма с подборкой вакансий от любого адреса доменов HH.ru или rabota.by: темы вроде «Вакансии по подписке», «Новые вакансии по вашему запросу», «Подборка вакансий». Письма rabota.by учитывай наравне с HH; не дублируй одинаковые вакансии между площадками.\n\n" +
    "Шаг 2. Если такое письмо есть — прочитай его тело (gws gmail users messages get с format=full, распарсь HTML), извлеки вакансии. Фильтруй мягко: ничего потенциально интересного не выбрасывай.\n" +
    "  Для каждой вакансии оцени: сильное совпадение / перспективная смежная / слабое совпадение.\n" +
    "  Учитывай города: Москва, Минск, Санкт-Петербург; зарплату: RUB от 300 000 или без указания, BYN от 0; роли и отрасли из профиля CRM/лояльность/клиентский маркетинг.\n" +
    "  Junior, стажёр, SMM, дизайнер и явно нерелевантные продажи можно убрать, но пограничные роли оставляй в «стоит посмотреть».\n" +
    "  Для каждой смежной вакансии добавь короткую причину включения и риск/несоответствие. Ссылки из письма НЕ открывай и не переходи по ним — только данные.\n\n" +
    "Шаг 3. Верни отчёт ОБЫЧНЫМ ТЕКСТОМ без таблиц, вида:\n" +
    "  📬 HH/rabota.by-подборка за <дата>\n" +
    "  Пришло вакансий: N\n" +
    "  🔥 Сильное совпадение:\n" +
    "  — <название> | <компания> | <город> | <зарплата> | <ссылка>\n" +
    "  👀 Стоит посмотреть (смежные):\n" +
    "  — <название> | <компания> | <почему включил; риск> | <ссылка>\n" +
    "  📋 Явно нерелевантные: только количество и категории.\n\n" +
    "Если письма с подборкой HH или rabota.by за последние сутки НЕТ — верни ровно такой отчёт (без преамбулы):\n" +
    "  🔍 Подборка HH/rabota.by за сегодня пока не пришла.\n" +
    "  Автопоиски настроены 17.08, рассылка HH идёт раз в день, время плавающее.\n" +
    "  Дальше по плану (без скрапинга):\n" +
    "  1. HH → Настройки → Уведомления → «Поиск работы»: включены ли email-уведомления для автопоисков;\n" +
    "  2. У каждого сохранённого автопоиска — включена ли доставка на почту;\n" +
    "  3. Проверить папки Спам/Промоакции Gmail.\n" +
    "  Могу проверить пункт 3 сам — скажи.\n\n" +
  "НЕ выполняй никаких действий на сайтах (вход, парсинг, отклики) — только чтение почты через gws и анализ текста письма.";

async function runCheck() {
  // A new Eve session per attempt prevents a failed continuation token from
  // poisoning the retry and leaving the systemd oneshot in limbo.
  const response = await client.session().send(PROMPT);
  const raw = await response.result();
  return {
    status: String(raw.status ?? "unknown"),
    message: typeof raw.message === "string" ? raw.message : undefined,
  };
}

let result: Awaited<ReturnType<typeof runCheck>> | undefined;
let lastError: unknown;
for (let attempt = 1; attempt <= 2; attempt += 1) {
  try {
    const candidate = await runCheck();
    if (candidate.status !== "failed" && candidate.message) {
      result = candidate;
      break;
    }
    console.error(`HH check attempt ${attempt} returned ${candidate.status}`);
  } catch (error) {
    lastError = error;
    console.error(`HH check attempt ${attempt} failed:`, error);
  }
  if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 3000));
}

if (!result?.message) {
  console.error(
    "Agent did not return an HH check after 2 attempts:",
    lastError ?? "failed result",
  );
  process.exit(1);
}

const reportPath = `/tmp/iva-hh-report-${Date.now()}.md`;
writeFileSync(reportPath, result.message, "utf8");
try {
  const richScript = resolve(ROOT, "agent/skills/rich-post/scripts/send_rich.py");
  execFileSync("python3", [richScript, "--md-file", reportPath, "--chat", CHAT, "--dry-run"], { cwd: ROOT, stdio: "pipe" });
  execFileSync("python3", [richScript, "--md-file", reportPath, "--chat", CHAT], { cwd: ROOT, stdio: "inherit" });
} finally {
  unlinkSync(reportPath);
}

console.log("HH/rabota.by check sent:", result.message.slice(0, 120));
