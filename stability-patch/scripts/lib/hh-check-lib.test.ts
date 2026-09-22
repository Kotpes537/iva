import assert from "node:assert/strict";
import test from "node:test";
import {
  dedupeVacancies,
  isAllowedSender,
  classifyVacancy,
  markSuccess,
  parseState,
  parseVacancies,
  serializeState,
  vacancyKey,
} from "./hh-check-lib.ts";

test("HH monitor accepts only official alert sender domains", () => {
  assert.equal(isAllowedSender("HH <noreply@hh.ru>"), true);
  assert.equal(isAllowedSender("Alerts <mail@jobs.rabota.by>"), true);
  assert.equal(isAllowedSender("HH <noreply@hh.ru.attacker.example>"), false);
});

test("HH monitor separates strong, adjacent and irrelevant vacancies", () => {
  assert.equal(classifyVacancy({
    title: "Руководитель CRM и программы лояльности",
    company: "Компания",
    city: "Минск",
    url: "https://hh.ru/vacancy/1",
  }), "strong");
  assert.equal(classifyVacancy({
    title: "Руководитель управления CRM и CVM",
    company: "Компания",
    city: "Минск",
    url: "https://hh.ru/vacancy/11",
  }), "strong");
  assert.equal(classifyVacancy({
    title: "Руководитель отдела продаж CRM-решений",
    company: "Компания",
    city: "Минск",
    url: "https://hh.ru/vacancy/2",
  }), "irrelevant");
  assert.equal(classifyVacancy({
    title: "Head of Growth",
    company: "Компания",
    city: "Екатеринбург",
    url: "https://hh.ru/vacancy/3",
  }), "irrelevant");
});

test("HH monitor normalizes tracking URLs and removes duplicate vacancy cards", () => {
  const html = [
    '<a href="https://hh.ru/vacancy/123?from=mail">Руководитель CRM</a>',
    '<a href="https://hh.ru/vacancy/123?from=another">Откликнуться</a>',
    '<a href="https://rabota.by/vacancy/456?utm=mail">Директор по лояльности</a>',
  ].join(" ");
  const vacancies = dedupeVacancies(parseVacancies(html, "hh.ru"));
  assert.equal(vacancies.length, 2);
  assert.equal(vacancies[0]?.url, "https://hh.ru/vacancy/123");
  assert.equal(vacancyKey(vacancies[1]!), "id:456");
});

test("HH checkpoint remains compatible with older state and retains vacancy keys", () => {
  const old = parseState('{"version":1,"processedIds":["mail-1"]}');
  assert.deepEqual(old.processedVacancyKeys, []);
  const next = markSuccess(old, ["mail-2"], ["id:123"], "2026-08-22T09:00:00.000Z");
  const roundTrip = parseState(serializeState(next));
  assert.deepEqual(roundTrip.processedIds, ["mail-1", "mail-2"]);
  assert.deepEqual(roundTrip.processedVacancyKeys, ["id:123"]);
});
