// Чистая логика монитора вакансий hh.ru / rabota.by. Никакого I/O, сети и процессов —
// только функции над данными, чтобы тесты гоняли всё, кроме тонкого оркестратора
// (scripts/hh-check.ts). Модель сюда не допускается: парсинг, дедупликация, лимиты,
// checkpoint и отчёт полностью детерминированы.

export const HH_CHECK_LIMITS = {
  /** Не больше стольких писем за запуск. */
  maxMails: 50,
  /** Суммарный потолок очищенного текста писем, который увидит парсер. */
  maxTotalTextChars: 60_000,
  /** Одна попытка, не дольше минуты — классификация необязательна. */
  modelTimeoutMs: 60_000,
  /** Сколько идентификаторов писем держим в checkpoint. */
  processedKeep: 500,
  /** Сколько уже показанных вакансий держим для дедупликации повторных подборок. */
  processedVacancyKeep: 1_000,
  /** Вакансий в отчёте, остальные — строкой «и ещё N». */
  reportVacancies: 30,
} as const;

export type Vacancy = {
  readonly title: string;
  readonly company: string;
  readonly city: string;
  readonly url: string;
};

export type HhState = {
  readonly version: 1;
  readonly processedIds: readonly string[];
  readonly processedVacancyKeys: readonly string[];
  readonly lastSuccessAt: string | null;
  readonly lastRunAt: string | null;
  readonly lastRunStatus: "ok" | "error" | null;
};

export const EMPTY_STATE: HhState = {
  version: 1,
  processedIds: [],
  processedVacancyKeys: [],
  lastSuccessAt: null,
  lastRunAt: null,
  lastRunStatus: null,
};

export function defaultState(): HhState {
  return { ...EMPTY_STATE };
}

// ---------------------------------------------------------------------------
// Отправитель: доменное правило, а не доверие Gmail-поиску.
// ---------------------------------------------------------------------------

const ALLOWED_DOMAINS = ["hh.ru", "rabota.by"] as const;

export function isAllowedSender(fromHeader: string): boolean {
  const email = fromHeader.match(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+)/)?.[1];
  if (!email) return false;
  const host = email.toLowerCase();
  return ALLOWED_DOMAINS.some(
    (d) => host === d || host.endsWith(`.${d}`),
  );
}

// ---------------------------------------------------------------------------
// HTML → текст
// ---------------------------------------------------------------------------

const COMMON_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  laquo: "«",
  raquo: "»",
  hellip: "…",
};

export function decodeEntities(text: string): string {
  return text.replace(
    /&(#x?[0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]+);/g,
    (whole, name: string) => {
      if (name[0] === "#") {
        const code =
          name[1] === "x" || name[1] === "X"
            ? parseInt(name.slice(2), 16)
            : parseInt(name.slice(1), 10);
        if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
        try {
          return String.fromCodePoint(code);
        } catch {
          return whole;
        }
      }
      return COMMON_ENTITIES[name] ?? whole;
    },
  );
}

export function stripInvisible(text: string): string {
  // Мягкие переносы, ZWSP/ZWJ, BOM, неразрывные узкие пробелы, ZWNJ.
  return text.replace(/[­​‌‍⁠﻿]/g, "");
}

export function htmlToText(html: string): string {
  let t = html;
  t = t.replace(/<script\b[\s\S]*?<\/script\s*>/gi, " ");
  t = t.replace(/<style\b[\s\S]*?<\/style\s*>/gi, " ");
  t = t.replace(/<!--[\s\S]*?-->/g, " ");
  t = t.replace(/<br\b[^>]*\/?>/gi, "\n");
  t = t.replace(/<\/(?:p|div|tr|table|h[1-6]|li|td|th)\s*>/gi, "\n");
  t = t.replace(/<[^>]*>/g, " ");
  t = decodeEntities(t);
  t = stripInvisible(t);
  t = t.replace(/[ \t]+/g, " ");
  t = t.replace(/ *\n */g, "\n");
  t = t.replace(/\n{3,}/g, "\n\n");
  return t.trim();
}

// ---------------------------------------------------------------------------
// Ссылки: нормализация — срезание трекинга и loginkey, чтобы в отчёт не ушли
// одноразовые токены и чтобы дедупликация ловила повторы из разных писем.
// ---------------------------------------------------------------------------

export function normalizeVacancyUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  const allowed = ALLOWED_DOMAINS.some(
    (d) => host === d || host.endsWith(`.${d}`),
  );
  if (!allowed) return null;
  // Только карточки вакансий: /vacancy/<id>.
  if (!/^\/vacancy\/\d+/.test(u.pathname)) return null;
  return `${u.protocol}//${host}${u.pathname}`;
}

// ---------------------------------------------------------------------------
// Парсинг вакансий из HTML письма.
//
// И hh.ru, и rabota.by шлют карточку как ссылку вида /vacancy/<id>?трекинг.
// У одной вакансии в письме бывает несколько ссылок с одним URL («Откликнуться»,
// логотип) — берём самый длинный осмысленный текст якоря как название, а компанию
// и город ищем в текстовом хвосте карточки после ссылки.
// ---------------------------------------------------------------------------

const JUNK_ANCHORS = new Set([
  "откликнуться",
  "отклик",
  "показать контакты",
  "вакансии",
  "все вакансии",
]);

function cleanInline(text: string): string {
  return decodeEntities(stripInvisible(text.replace(/<[^>]+>/g, " ")))
    .replace(/\s+/g, " ")
    .trim();
}

function extractVacancyId(url: string): string | null {
  return url.match(/\/vacancy\/(\d+)/)?.[1] ?? null;
}

export function parseVacancies(html: string, source: string): Vacancy[] {
  const anchorRe =
    /<a\b[^>]*?href\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/a\s*>/gi;
  type Card = { title: string; tail: string };
  const byId = new Map<string, Card>();
  const order: string[] = [];

  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(html)) !== null) {
    const norm = normalizeVacancyUrl(m[1]);
    if (!norm) continue;
    const id = extractVacancyId(norm);
    if (!id) continue;
    const anchorText = cleanInline(m[2]);
    const tail = html.slice(m.index + m[0].length, m.index + m[0].length + 400);
    const prev = byId.get(id);
    if (!prev) {
      byId.set(id, { title: anchorText, tail });
      order.push(id);
    } else {
      const junk = JUNK_ANCHORS.has(anchorText.toLowerCase());
      const prevJunk = JUNK_ANCHORS.has(prev.title.toLowerCase());
      const better =
        (prevJunk && !junk) ||
        (!junk && !prevJunk && anchorText.length > prev.title.length);
      byId.set(id, {
        title: better ? anchorText : prev.title,
        tail: prev.tail.length >= tail.length ? prev.tail : tail,
      });
    }
  }

  const out: Vacancy[] = [];
  for (const id of order) {
    const card = byId.get(id);
    if (!card) continue;
    const title = card.title;
    if (!title || title.length < 3 || JUNK_ANCHORS.has(title.toLowerCase()))
      continue;
    const { company, city } = parseTail(card.tail, source, title);
    out.push({
      title,
      company,
      city,
      url: `https://${source}/vacancy/${id}`,
    });
  }
  return out;
}

// Хвост карточки после ссылки с названием: обычно «Компания, город» или
// «Компания · Минск» (rabota.by). Берём первую осмысленную строку.
function parseTail(
  tailHtml: string,
  _source: string,
  title: string,
): { company: string; city: string } {
  const text = htmlToText(tailHtml);
  for (const rawLine of text.split("\n")) {
    let line = rawLine.trim();
    if (!line) continue;
    // «Откликнуться» и служебные куски пропускаем.
    if (JUNK_ANCHORS.has(line.toLowerCase())) continue;
    // Та же строка, что и название (повтор) — пропускаем.
    if (line === title) continue;
    // Отрезаем типичные приставки.
    line = line.replace(/^(?:новая\s+)?(?:компания|работодатель)\s*[:—-]\s*/i, "");
    if (line.length < 2) continue;
    // Делители между компанией и городом.
    const parts = line
      .split(/\s+(?:—|–|•|·|\||,)\s+/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (parts.length >= 2) {
      return { company: parts[0] ?? "", city: parts[1] ?? "" };
    }
    return { company: line, city: "" };
  }
  return { company: "", city: "" };
}

// ---------------------------------------------------------------------------
// Дедупликация: по ссылке (id вакансии), иначе по паре название+компания.
// ---------------------------------------------------------------------------

export function vacancyKey(v: Vacancy): string {
  const id = extractVacancyId(v.url);
  if (id) return `id:${id}`;
  return `tc:${v.title.toLowerCase()}|${v.company.toLowerCase()}`;
}

export function dedupeVacancies(vacancies: readonly Vacancy[]): Vacancy[] {
  const seen = new Set<string>();
  const out: Vacancy[] = [];
  for (const v of vacancies) {
    const k = vacancyKey(v);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Консервативный фильтр релевантности. Он не «угадывает» по модели: в Telegram
// попадают только роли, для которых есть явный сигнал CRM/маркетинга/роста и
// руководящей или смежной продуктовой функции. Полный список остаётся в файле.
// ---------------------------------------------------------------------------

const HARD_EXCLUSIONS = [
  "продавец", "кассир", "стаж", "intern", "junior", "smm", "дизайнер",
  "developer", "разработчик", "техподдерж", "support", "оператор call",
  "менеджер по продаж", "руководитель отдела продаж", "начальник отдела продаж",
  "руководитель продаж", "директор по продаж", "лидер продаж", "head of sales",
  "sales manager", "sales director", "коммерческий директор",
];
const DIRECT_SIGNALS = ["crm", "cvm", "лояльн", "клиентск", "маркет", "retention"];
const ADJACENT_SIGNALS = [
  "e-commerce", "ecommerce", "growth", "performance", "digital", "бренд", "продукт",
];
const ROLE_SIGNALS = [
  "руковод", "директор", "head", "lead", "product manager", "продукт",
  "менеджер", "manager",
];
const TARGET_CITIES = ["минск", "москва", "санкт-петербург", "петербург", "spb"];

export type VacancyFit = "strong" | "adjacent" | "irrelevant";

export function classifyVacancy(vacancy: Vacancy): VacancyFit {
  const title = vacancy.title.toLowerCase();
  const city = vacancy.city.toLowerCase();
  if (HARD_EXCLUSIONS.some((signal) => title.includes(signal))) return "irrelevant";

  const direct = DIRECT_SIGNALS.some((signal) => title.includes(signal));
  const adjacent = ADJACENT_SIGNALS.some((signal) => title.includes(signal));
  const role = ROLE_SIGNALS.some((signal) => title.includes(signal));
  if (!role || (!direct && !adjacent)) return "irrelevant";

  // If the parsed city is explicit, keep recommendations to the agreed geography.
  if (city && !TARGET_CITIES.some((name) => city.includes(name))) return "irrelevant";
  return direct ? "strong" : "adjacent";
}

export function isRelevantVacancy(vacancy: Vacancy): boolean {
  return classifyVacancy(vacancy) !== "irrelevant";
}

// ---------------------------------------------------------------------------
// Лимиты входа: ≤50 писем, ≤60 000 символов суммарного текста.
// ---------------------------------------------------------------------------

export function capTexts(
  texts: readonly string[],
  maxTotal = HH_CHECK_LIMITS.maxTotalTextChars,
): string[] {
  const out: string[] = [];
  let used = 0;
  for (const t of texts) {
    if (used >= maxTotal) break;
    const room = maxTotal - used;
    out.push(t.length <= room ? t : t.slice(0, room));
    used += Math.min(t.length, room);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Классификация моделью — необязательный этап над готовыми данными.
// ---------------------------------------------------------------------------

export const VACANCY_CLASSES = [
  "сильное совпадение",
  "перспективная смежная",
  "стоит посмотреть",
] as const;

export type VacancyClass = (typeof VACANCY_CLASSES)[number];

export function buildClassificationPrompt(vacancies: readonly Vacancy[]): string {
  const list = vacancies
    .map(
      (v, i) =>
        `${i + 1}. ${v.title} — ${v.company || "компания не указана"}` +
        (v.city ? `, ${v.city}` : ""),
    )
    .join("\n");
  return [
    "Ты классифицируешь вакансии для кандидата: зам. директора по маркетингу,",
    "Минск. Ищет руководящие роли в маркетинге, CRM/лояльности, e-com,",
    "performance, росте; смежное — продакт, клиентский сервис-лидерство,",
    "управление проектами в digital.",
    "",
    "Для КАЖДОЙ вакансии из списка верни ровно одну строку:",
    "<номер>|<класс>|<короткая причина до 8 слов>",
    "Класс строго один из: сильное совпадение | перспективная смежная | стоит посмотреть",
    "Ничего кроме этих строк не пиши.",
    "",
    "Вакансии:",
    list,
  ].join("\n");
}

// Строгая валидация ответа: только строки «N|класс|причина», класс из списка,
// номера в пределах списка и без дыр в начале (модель обязана покрыть первую
// вакансию, иначе ответ считаем мусором). Частично покрытый хвост допустим.
export function parseClassification(
  text: string,
  count: number,
): Map<number, { cls: VacancyClass; reason: string }> | null {
  const out = new Map<number, { cls: VacancyClass; reason: string }>();
  let sawAny = false;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^(\d{1,3})\s*\|\s*([^|]+?)\s*\|\s*(.+)$/);
    if (!m) return null;
    const n = Number(m[1]);
    if (!Number.isInteger(n) || n < 1 || n > count) return null;
    const cls = (m[2] ?? "").trim().toLowerCase() as VacancyClass;
    if (!(VACANCY_CLASSES as readonly string[]).includes(cls)) return null;
    const reason = (m[3] ?? "").trim().slice(0, 120);
    if (!reason) return null;
    out.set(n, { cls, reason });
    sawAny = true;
  }
  if (!sawAny) return null;
  // Классификация, пропустившая первую вакансию, — признак рассинхрона.
  if (!out.has(1)) return null;
  return out;
}

// ---------------------------------------------------------------------------
// Отчёт (markdown для sendTelegramHtml): дата, числа, список вакансий.
// ---------------------------------------------------------------------------

export type ReportInput = {
  readonly now: Date;
  readonly mailsTotal: number;
  readonly newMails: number;
  readonly vacancies: readonly Vacancy[];
  readonly classification:
    | { readonly status: "ok"; readonly byIndex: Map<number, { cls: VacancyClass; reason: string }> }
    | { readonly status: "skipped" }
    | { readonly status: "unavailable"; readonly reason: string };
};

const CLASS_BADGE: Record<VacancyClass, string> = {
  "сильное совпадение": "🎯",
  "перспективная смежная": "🔀",
  "стоит посмотреть": "👀",
};

export function buildReport(input: ReportInput): string {
  const date = input.now.toLocaleDateString("ru-RU", {
    timeZone: "Europe/Minsk",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const lines: string[] = [];
  lines.push(`<b>Вакансии HH.ru / rabota.by — ${date}</b>`);
  lines.push(
    `Писем за сутки: ${input.mailsTotal}, новых: ${input.newMails}. ` +
      `Вакансий: ${input.vacancies.length}.`,
  );
  if (input.vacancies.length === 0) {
    lines.push("", "Новых вакансий нет.");
  } else {
    lines.push("");
    const shown = input.vacancies.slice(0, HH_CHECK_LIMITS.reportVacancies);
    shown.forEach((v, i) => {
      let badge = "";
      if (input.classification.status === "ok") {
        const c = input.classification.byIndex.get(i + 1);
        if (c) badge = `${CLASS_BADGE[c.cls]} `;
      }
      const where = [v.company, v.city].filter(Boolean).join(", ");
      lines.push(
        `${i + 1}. ${badge}<a href="${v.url}">${escapeMd(v.title)}</a>` +
          (where ? ` — ${escapeMd(where)}` : ""),
      );
    });
    if (input.vacancies.length > shown.length) {
      lines.push(`…и ещё ${input.vacancies.length - shown.length}.`);
    }
  }
  if (input.classification.status === "unavailable") {
    lines.push("", `<i>Классификация моделью недоступна (${escapeMd(input.classification.reason)}).</i>`);
  } else if (input.classification.status === "ok") {
    lines.push(
      "",
      "🎯 сильное совпадение · 🔀 перспективная смежная · 👀 стоит посмотреть",
    );
  }
  return lines.join("\n");
}

function escapeMd(text: string): string {
  // В HTML-режиме Telegram опасны только <, >, & — outbox конвертирует сам,
  // но сырой текст всё равно чистим.
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// ---------------------------------------------------------------------------
// Checkpoint: валидация при чтении, усечение при записи. Атомарность записи —
// на стороне оркестратора (tmp + rename).
// ---------------------------------------------------------------------------

export function parseState(raw: string): HhState {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return defaultState();
  }
  if (typeof data !== "object" || data === null) return defaultState();
  const d = data as Record<string, unknown>;
  const ids = Array.isArray(d["processedIds"])
    ? d["processedIds"].filter((x): x is string => typeof x === "string")
    : [];
  const vacancyKeys = Array.isArray(d["processedVacancyKeys"])
    ? d["processedVacancyKeys"].filter((x): x is string => typeof x === "string")
    : [];
  const str = (k: string): string | null =>
    typeof d[k] === "string" ? (d[k] as string) : null;
  const status = d["lastRunStatus"];
  return {
    version: 1,
    processedIds: ids.slice(-HH_CHECK_LIMITS.processedKeep),
    processedVacancyKeys: vacancyKeys.slice(-HH_CHECK_LIMITS.processedVacancyKeep),
    lastSuccessAt: str("lastSuccessAt"),
    lastRunAt: str("lastRunAt"),
    lastRunStatus:
      status === "ok" || status === "error" ? status : null,
  };
}

export function serializeState(state: HhState): string {
  return (
    JSON.stringify(
      {
        ...state,
        processedIds: state.processedIds.slice(-HH_CHECK_LIMITS.processedKeep),
        processedVacancyKeys: state.processedVacancyKeys.slice(
          -HH_CHECK_LIMITS.processedVacancyKeep,
        ),
      },
      null,
      2,
    ) + "\n"
  );
}

export function markSuccess(
  state: HhState,
  doneIds: readonly string[],
  doneVacancyKeys: readonly string[],
  nowIso: string,
): HhState {
  return {
    version: 1,
    processedIds: [...new Set([...state.processedIds, ...doneIds])].slice(
      -HH_CHECK_LIMITS.processedKeep,
    ),
    processedVacancyKeys: [...new Set([
      ...state.processedVacancyKeys,
      ...doneVacancyKeys,
    ])].slice(-HH_CHECK_LIMITS.processedVacancyKeep),
    lastSuccessAt: nowIso,
    lastRunAt: nowIso,
    lastRunStatus: "ok",
  };
}

export function markFailure(state: HhState, nowIso: string): HhState {
  return {
    ...state,
    lastRunAt: nowIso,
    lastRunStatus: "error",
  };
}
