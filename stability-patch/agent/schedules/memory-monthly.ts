// Nitro scheduled task — thin spawner, replaces deploy/iva-memory-monthly.{service,timer}.
// See memory-daily.ts for the shared rationale (local-time cron, flock, no logic moved here).
import { defineSchedule } from "eve/schedules";
import { memoryRollupJob } from "../lib/schedule-paths.js";
import { SCHEDULE_CRON } from "../lib/schedule-table.js";
import { runScheduledJob } from "../lib/schedule-runner.js";

export default defineSchedule({
  cron: SCHEDULE_CRON["memory-monthly"],
  run({ waitUntil }) {
    if (process.env.IVA_MEMORY_EVE_SCHEDULES === "0") return;
    waitUntil(runScheduledJob(memoryRollupJob("monthly")));
  },
});
