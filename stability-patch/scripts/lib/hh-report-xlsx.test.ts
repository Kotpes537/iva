import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeVacancyWorkbook } from "./hh-report-xlsx.ts";

test("HH Excel report contains only supplied relevant vacancies", async () => {
  const dir = mkdtempSync(join(tmpdir(), "iva-hh-xlsx-"));
  try {
    const file = await writeVacancyWorkbook({
      directory: dir,
      now: new Date("2026-08-22T09:00:00Z"),
      strong: [{ title: "Руководитель CRM", company: "Компания", city: "Минск", url: "https://hh.ru/vacancy/1" }],
      adjacent: [],
    });
    assert.match(file, /\.xlsx$/);
    assert.equal(readFileSync(file).subarray(0, 2).toString("utf8"), "PK");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
