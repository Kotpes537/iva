import { createReadStream, createWriteStream } from "node:fs";
import { promises as fs } from "node:fs";
import { join } from "node:path";

const vault = "vault";
const backupDir = process.env.BACKUP_DIR;
const minCorruptBytes = 256 * 1024;
const descriptionMarker = Buffer.from("description: >-\n");
const tagsMarker = Buffer.from("\ntags:");

async function walk(dir, files = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== ".git") await walk(path, files);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(path);
    }
  }
  return files;
}

async function readRange(path, start, length) {
  const handle = await fs.open(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function findMarker(path, marker, start) {
  const stream = createReadStream(path, { start, highWaterMark: 64 * 1024 });
  let offset = start;
  let carry = Buffer.alloc(0);

  for await (const chunk of stream) {
    const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    const index = data.indexOf(marker);
    if (index !== -1) return offset - carry.length + index;
    carry = data.subarray(Math.max(0, data.length - marker.length + 1));
    offset += chunk.length;
  }

  return -1;
}

async function appendRange(sourcePath, output, start, end) {
  if (end < start) return;
  await new Promise((resolve, reject) => {
    const input = createReadStream(sourcePath, { start, end });
    input.on("error", reject);
    input.on("end", resolve);
    input.pipe(output, { end: false });
  });
}

function compactDescription(sample) {
  let text = sample.toString("utf8").replace(/\uFFFD+$/g, "").replace(/\s+/g, " ").trim();
  const needle = text.slice(0, 120);
  const repeatedAt = needle.length >= 80 ? text.indexOf(needle, needle.length) : -1;
  if (repeatedAt > 0) text = text.slice(0, repeatedAt);
  return text.slice(0, 1200).trim();
}

const changed = [];
for (const file of await walk(vault)) {
  const before = await fs.stat(file);
  if (before.size < minCorruptBytes) continue;

  const head = await readRange(file, 0, 64 * 1024);
  const descriptionAt = head.indexOf(descriptionMarker);
  if (descriptionAt === -1) continue;

  const descriptionStart = descriptionAt + descriptionMarker.length;
  const tagsAt = await findMarker(file, tagsMarker, descriptionStart);
  if (tagsAt === -1 || tagsAt - descriptionStart < minCorruptBytes) continue;

  const description = compactDescription(await readRange(file, descriptionStart, 8 * 1024));
  if (!description) continue;

  const temp = `${file}.repair-${process.pid}`;
  const output = createWriteStream(temp, { mode: before.mode });
  await appendRange(file, output, 0, descriptionAt - 1);
  output.write(`description: >-\n  ${description}\n`);
  await appendRange(file, output, tagsAt + 1, before.size - 1);
  await new Promise((resolve, reject) => {
    output.on("error", reject);
    output.on("finish", resolve);
    output.end();
  });

  await fs.rename(temp, file);
  const after = await fs.stat(file);
  changed.push({ file, before: before.size, after: after.size, descriptionChars: description.length });
}

const report = [
  "file\tbefore_bytes\tafter_bytes\tdescription_chars",
  ...changed.map((item) => [item.file, item.before, item.after, item.descriptionChars].join("\t")),
  "",
].join("\n");

await fs.writeFile(join(backupDir, "repair-report.tsv"), report);
console.log(`repaired_files=${changed.length}`);
for (const item of changed) console.log(`${item.file}\t${item.before} -> ${item.after}`);
