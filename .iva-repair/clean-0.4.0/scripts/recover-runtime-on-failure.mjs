import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const result = process.env.SERVICE_RESULT ?? "unknown";
const recoverable = new Set(["exit-code", "signal", "core-dump", "oom-kill", "timeout", "watchdog"]);
const clearRunningOnCleanStop = process.env.IVA_CLEAR_RUNNING_ON_CLEAN_STOP === "1";

const root = process.env.IVA_ROOT ?? "/root/iva";
const data = process.env.ASSISTANT_DATA_DIR ?? join(root, "data");

function archiveRunningWorkflows(recovery) {
  const workflow = join(root, ".eve", ".workflow-data");
  const runs = join(workflow, "runs");
  const events = join(workflow, "events");
  if (!existsSync(runs)) return [];

  const archivedRuns = join(recovery, "runs");
  const archivedEvents = join(recovery, "events");
  const moved = [];
  for (const name of readdirSync(runs)) {
    if (!name.endsWith(".json")) continue;
    const source = join(runs, name);
    try {
      if (JSON.parse(readFileSync(source, "utf8")).status !== "running") continue;
    } catch {
      continue;
    }

    const runId = name.slice(0, -".json".length);
    mkdirSync(archivedRuns, { recursive: true, mode: 0o700 });
    renameSync(source, join(archivedRuns, name));
    moved.push(source);
    if (!existsSync(events)) continue;
    for (const event of readdirSync(events)) {
      if (!event.startsWith(`${runId}-`) || !event.endsWith(".json")) continue;
      mkdirSync(archivedEvents, { recursive: true, mode: 0o700 });
      const eventSource = join(events, event);
      renameSync(eventSource, join(archivedEvents, event));
      moved.push(eventSource);
    }
  }
  return moved;
}

if (result === "success" && clearRunningOnCleanStop) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const recovery = join(data, "recovery", `runtime-clean-stop-${stamp}`);
  mkdirSync(recovery, { recursive: true, mode: 0o700 });
  const moved = archiveRunningWorkflows(recovery);
  writeFileSync(
    join(recovery, "reason.json"),
    JSON.stringify({ result, recoveredAt: new Date().toISOString(), moved }, null, 2) + "\n",
    { mode: 0o600 },
  );
  console.error(`runtime-recovery: archived ${moved.length} running runtime files after clean stop`);
  process.exit(0);
}

if (!recoverable.has(result)) {
  console.log(`runtime-recovery: skipped (service result: ${result})`);
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const recovery = join(data, "recovery", `runtime-crash-${stamp}`);
const targets = [
  join(root, ".eve", ".workflow-data"),
  join(data, "run-status.d"),
];

mkdirSync(recovery, { recursive: true, mode: 0o700 });
const moved = [];
for (const target of targets) {
  if (!existsSync(target)) continue;
  const destination = join(recovery, target.replace(/^\/+/, "").replaceAll("/", "__"));
  renameSync(target, destination);
  moved.push(target);
}

// Eve's release-local .workflow-data path is a symlink to this shared target.
// Recreate both runtime roots after quarantine so the next start never follows
// a dangling symlink or fails while creating a child of a missing directory.
mkdirSync(join(root, ".eve", ".workflow-data"), { recursive: true, mode: 0o700 });
mkdirSync(join(data, "run-status.d"), { recursive: true, mode: 0o700 });

writeFileSync(
  join(recovery, "reason.json"),
  JSON.stringify({ result, recoveredAt: new Date().toISOString(), moved }, null, 2) + "\n",
  { mode: 0o600 },
);
console.error(`runtime-recovery: quarantined ${moved.length} runtime paths after ${result}`);
