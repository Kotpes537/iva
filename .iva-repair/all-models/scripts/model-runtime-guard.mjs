#!/usr/bin/env node
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  lstatSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_PATH = join(ROOT, ".env");

function readEnv(path) {
  const values = {};
  if (!existsSync(path)) return values;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
  return values;
}
function writeState(state) {
  mkdirSync(dirname(STATE_PATH), { recursive: true, mode: 0o700 });
  const tmp = STATE_PATH + ".tmp-" + process.pid;
  writeFileSync(tmp, JSON.stringify(state) + "\n", { mode: 0o600 });
  renameSync(tmp, STATE_PATH);
}
function readState() {
  try {
    const value = JSON.parse(readFileSync(STATE_PATH, "utf8"));
    return value &&
      typeof value.provider === "string" &&
      typeof value.model === "string"
      ? value
      : null;
  } catch {
    return null;
  }
}
function quarantine(path, stamp) {
  if (!existsSync(path)) return;
  const stat = lstatSync(path);
  try {
    chmodSync(path, stat.isDirectory() ? 0o700 : 0o600);
  } catch {}
  const base = path + ".trash-model-" + stamp;
  let destination = base;
  let suffix = 1;
  while (existsSync(destination)) destination = base + "-" + suffix++;
  renameSync(path, destination);
  console.log(
    "[model-guard] " +
      relative(ROOT, path) +
      " -> " +
      relative(ROOT, destination),
  );
}

const env = readEnv(ENV_PATH);
const dataDirRaw = env.ASSISTANT_DATA_DIR || "data";
const dataDir = dataDirRaw.startsWith("/") ? dataDirRaw : join(ROOT, dataDirRaw);
// The fingerprint belongs to persistent runtime data, not to one release.
// Otherwise every symlink flip looks like a first boot and an incompatible
// model change can inherit the previous release's workflow state.
const STATE_PATH = join(dataDir, "model-runtime-fingerprint.json");
const provider = (env.MODEL_PROVIDER || "ollama").trim().toLowerCase();
const modelVar =
  {
    codex: "CODEX_MODEL",
    ollama: "OLLAMA_MODEL",
    opencode: "OPENCODE_MODEL",
    openrouter: "OPENROUTER_MODEL",
    gemini: "GEMINI_MODEL",
    kimi: "KIMI_MODEL",
    custom: "CUSTOM_MODEL",
  }[provider] || "";
const rawModel = ((modelVar && env[modelVar]) || "").trim();
const model =
  provider === "opencode"
    ? rawModel.replace(/^opencode-go\//, "")
    : provider === "gemini"
      ? rawModel.replace(/^models\//, "")
      : rawModel;
const transport =
  provider === "custom" ? (env.CUSTOM_BASE_URL || "").trim().replace(/\/+$/, "") : "";
const current = {
  provider,
  model,
  transport,
  fingerprint: createHash("sha256")
    .update(provider + "\n" + model + "\n" + transport)
    .digest("hex"),
};
const previous = readState();

if (!previous) {
  writeState(current);
  console.log("[model-guard] initialized: " + provider + "/" + (model || "default"));
  process.exit(0);
}
if (
  previous.provider === provider &&
  previous.model === model &&
  (previous.transport || "") === transport
)
  process.exit(0);

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
console.log(
  "[model-guard] model changed " +
    previous.provider +
    "/" +
    (previous.model || "default") +
    " -> " +
    provider +
    "/" +
    (model || "default") +
    "; resetting runtime",
);
for (const target of [
  join(ROOT, ".eve", ".workflow-data"),
  join(ROOT, ".workflow-data"),
  join(dataDir, "run-status.d"),
  join(dataDir, "run-status.json"),
  join(dataDir, "telegram-queue.json"),
  join(dataDir, "telegram-inbox.json"),
]) {
  quarantine(target, stamp);
}
writeState(current);
console.log("[model-guard] runtime reset complete; Telegram backlog will be skipped");
