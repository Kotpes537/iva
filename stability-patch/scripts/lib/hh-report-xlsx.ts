import ExcelJS from "exceljs";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Vacancy } from "./hh-check-lib.ts";

export async function writeVacancyWorkbook({
  directory,
  now,
  strong,
  adjacent,
}: {
  directory: string;
  now: Date;
  strong: readonly Vacancy[];
  adjacent: readonly Vacancy[];
}): Promise<string> {
  mkdirSync(directory, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const file = join(directory, `vacancies-${stamp}.xlsx`);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Iva";
  workbook.created = now;

  const summary = workbook.addWorksheet("Сводка");
  summary.columns = [
    { header: "Показатель", key: "name", width: 34 },
    { header: "Значение", key: "value", width: 18 },
  ];
  summary.addRows([
    { name: "Сформирован", value: now.toLocaleString("ru-RU", { timeZone: "Europe/Minsk" }) },
    { name: "Сильное совпадение", value: strong.length },
    { name: "Перспективные смежные", value: adjacent.length },
    { name: "Всего в файле", value: strong.length + adjacent.length },
  ]);

  const sheet = workbook.addWorksheet("Подходящие вакансии");
  sheet.columns = [
    { header: "Категория", key: "fit", width: 28 },
    { header: "Вакансия", key: "title", width: 44 },
    { header: "Компания", key: "company", width: 30 },
    { header: "Город", key: "city", width: 20 },
    { header: "Ссылка", key: "url", width: 58 },
  ];
  const add = (fit: string, vacancies: readonly Vacancy[]) => {
    for (const vacancy of vacancies) {
      const row = sheet.addRow({
        fit,
        title: vacancy.title,
        company: vacancy.company,
        city: vacancy.city,
        url: vacancy.url,
      });
      const link = row.getCell("url");
      link.value = { text: vacancy.url, hyperlink: vacancy.url };
      link.font = { color: { argb: "FF0563C1" }, underline: true };
      row.getCell("fit").fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: fit.startsWith("Сильное") ? "FFD9EAD3" : "FFFFF2CC" },
      };
    }
  };
  add("Сильное совпадение", strong);
  add("Перспективные смежные", adjacent);

  for (const current of [summary, sheet]) {
    const header = current.getRow(1);
    header.font = { bold: true, color: { argb: "FFFFFFFF" } };
    header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
    header.alignment = { vertical: "middle" };
  }
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = "A1:E1";
  await workbook.xlsx.writeFile(file);
  chmodSync(file, 0o600);
  return file;
}
