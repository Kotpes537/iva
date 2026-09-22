import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const root = process.env.IVA_ROOT ?? "/root/iva";
const data = process.env.ASSISTANT_DATA_DIR ?? join(root, "data");
const graceMs = Number(process.env.IVA_STALLED_COMPLETION_GRACE_MS ?? "120000");
const workflow = join(root, ".eve", ".workflow-data");
const runsDir = join(workflow, "runs");
const eventsDir = join(workflow, "events");

if (!Number.isSafeInteger(graceMs) || graceMs < 60_000)
  throw new Error("IVA_STALLED_COMPLETION_GRACE_MS must be at least 60000");

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function lastDeliveredTurnControl(runId) {
  if (!existsSync(eventsDir)) return null;
  let latest = null;
  for (const name of readdirSync(eventsDir)) {
    if (!name.startsWith(`${runId}-`) || !name.endsWith(".json")) continue;
    const event = readJson(join(eventsDir, name));
    if (
      event?.eventType !== "hook_received" ||
      typeof event?.eventData?.token !== "string" ||
      !event.eventData.token.startsWith(`${runId}:turn-control:`)
    )
      continue;
    const at = Date.parse(event.createdAt);
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

function archive(runId, deliveredAt) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const destination = join(data, "recovery", `stalled-completion-${stamp}`, runId);
  const archivedEvents = join(destination, "events");
  mkdirSync(archivedEvents, { recursive: true, mode: 0o700 });

  const run = join(runsDir, `${runId}.json`);
  renameSync(run, join(destination, `${runId}.json`));
  let eventCount = 0;
  if (existsSync(eventsDir)) {
    for (const name of readdirSync(eventsDir)) {
      if (!name.startsWith(`${runId}-`) || !name.endsWith(".json")) continue;
      renameSync(join(eventsDir, name), join(archivedEvents, name));
      eventCount++;
    }
  }
  writeFileSync(
    join(destination, "reason.json"),
    JSON.stringify(
      { runId, deliveredAt: new Date(deliveredAt).toISOString(), recoveredAt: new Date().toISOString(), eventCount },
      null,
      2,
    ) + "\n",
    { mode: 0o600 },
  );
  return eventCount;
}

if (!existsSync(runsDir)) process.exit(0);

const cutoff = Date.now() - graceMs;
let recovered = 0;
for (const name of readdirSync(runsDir)) {
  if (!name.endsWith(".json")) continue;
  const runId = name.slice(0, -".json".length);
  const run = readJson(join(runsDir, name));
  if (run?.status !== "running" || run?.workflowName !== "workflow//eve//workflowEntry") continue;
  const deliveredAt = lastDeliveredTurnControl(runId);
  if (deliveredAt === null || deliveredAt > cutoff) continue;
  const events = archive(runId, deliveredAt);
  recovered++;
  console.error(`stalled-completion-guard: archived ${runId} (${events} events)`);
}

if (recovered === 0) console.log("stalled-completion-guard: no stale completed workflows");
