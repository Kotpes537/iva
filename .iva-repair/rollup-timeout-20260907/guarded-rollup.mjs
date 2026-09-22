// Runs a memory rollup outside the Iva web process. This deliberately has no
// catch-up behaviour: a missed night is safer than replaying a large LLM task
// while Telegram users are waiting for answers after a restart.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawn } from "node:child_process";

const period = process.argv[2];
const validPeriods = new Set(["daily", "weekly", "monthly", "yearly"]);

if (!validPeriods.has(period)) {
  console.error("usage: guarded-rollup.mjs <daily|weekly|monthly|yearly>");
  process.exit(64);
}

const dataDir = resolve(process.env.ASSISTANT_DATA_DIR ?? "data");
const statusDir = resolve(dataDir, "run-status.d");
const activeGraceMs = 10 * 60 * 1000;
const DEFAULT_PROCESS_TIMEOUT_MS = 12 * 60 * 1000;

function resolveProcessTimeoutMs(raw) {
  if (raw === undefined || String(raw).trim() === "")
    return DEFAULT_PROCESS_TIMEOUT_MS;
  const timeoutMs = Number(raw);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 60_000) {
    console.error(
      `memory-worker: invalid ROLLUP_PROCESS_TIMEOUT_MS=${String(raw)}; using ${DEFAULT_PROCESS_TIMEOUT_MS}ms`,
    );
    return DEFAULT_PROCESS_TIMEOUT_MS;
  }
  return timeoutMs;
}

function hasRecentInteractiveTurn() {
  try {
    for (const entry of readdirSync(statusDir)) {
      if (!entry.endsWith(".json")) continue;
      const raw = readFileSync(resolve(statusDir, entry), "utf8");
      const status = JSON.parse(raw);
      if (status?.status !== "running") continue;
      const updatedAt = Number(status?.updatedAt ?? status?.ingressAt ?? 0);
      if (Number.isFinite(updatedAt) && Date.now() - updatedAt < activeGraceMs)
        return entry;
    }
  } catch (error) {
    if (error?.code !== "ENOENT")
      console.error("memory-worker: cannot inspect interactive status:", error);
  }
  return null;
}

const busy = hasRecentInteractiveTurn();
if (busy) {
  console.log(`memory-worker: skipped ${period}; Telegram turn is active (${busy})`);
  process.exit(0);
}

const port = process.env.IVA_PORT ?? "8723";
try {
  const response = await fetch(`http://127.0.0.1:${port}/`, {
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
} catch (error) {
  console.error("memory-worker: Iva is unavailable; skipping rollup:", error);
  process.exit(1);
}

console.log(`memory-worker: starting isolated ${period} rollup`);
const child = spawn(
  process.execPath,
  ["--env-file=.env", "scripts/memory/rollup.ts", period],
  { cwd: process.cwd(), env: process.env, stdio: "inherit" },
);
const processTimeoutMs = resolveProcessTimeoutMs(
  process.env.ROLLUP_PROCESS_TIMEOUT_MS,
);
// This is intentionally outside the Eve client.  A hung response can prevent
// an in-process Promise timeout from being observed, whereas this watchdog can
// always end the child before systemd has to terminate the whole service.
const watchdog = setTimeout(() => {
  console.error(
    `memory-worker: ${period} rollup exceeded ${Math.round(processTimeoutMs / 60_000)} minutes; terminating child`,
  );
  child.kill("SIGTERM");
}, processTimeoutMs);

child.once("error", (error) => {
  clearTimeout(watchdog);
  console.error("memory-worker: could not start rollup:", error);
  process.exit(1);
});
child.once("exit", (code, signal) => {
  clearTimeout(watchdog);
  if (signal) {
    console.error(`memory-worker: rollup stopped by ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
