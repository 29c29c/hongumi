import { db } from "./db";
import { scheduleSlot } from "./rules";

const batchSize = 1000;
const day = 86400_000;

// Share the claim lock with worker.ts: concurrent workers cannot enqueue or
// compact a task while another worker is claiming it.
export async function scheduleSubscriptionJobs(now = new Date()) {
  const slot = scheduleSlot(now);
  const slotStart = new Date(`${slot.slice(0, 10)}T${slot.slice(-2)}:00:00+08:00`);
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(72419312)::text`;
    // Older versions queued every missed slot, even while paused. Retain the
    // running task, or the most advanced retry, without resetting its backoff.
    await tx.$executeRaw`WITH ranked AS (
      SELECT key, status, row_number() OVER (
        PARTITION BY regexp_replace(key, '^.*:', '')
        ORDER BY (status LIKE 'RUNNING:%') DESC, attempts DESC, "availableAt" DESC, key
      ) AS position FROM "JobRun" WHERE key LIKE 'seasons:%' AND "finishedAt" IS NULL
    ), obsolete AS (
      SELECT key FROM ranked WHERE position > 1 AND status NOT LIKE 'RUNNING:%' LIMIT ${batchSize}
    ) DELETE FROM "JobRun" WHERE key IN (SELECT key FROM obsolete)`;
    if ((await tx.quarterControl.findUnique({ where: { id: "global" } }))?.paused !== false) return;
    await tx.$executeRaw`INSERT INTO "JobRun" (key)
      SELECT 'seasons:' || ${slot} || ':' || s.id FROM "Series" s
      WHERE s."mergedIntoId" IS NULL AND EXISTS (SELECT 1 FROM "Subscription" sub WHERE sub."seriesId" = s.id)
      AND NOT EXISTS (SELECT 1 FROM "JobRun" j WHERE j.key LIKE 'seasons:%'
        AND j."finishedAt" IS NULL AND regexp_replace(j.key, '^.*:', '') = s.id)
      AND NOT EXISTS (SELECT 1 FROM "JobRun" j WHERE j.key LIKE 'seasons:%'
        AND j."finishedAt" >= ${slotStart} AND regexp_replace(j.key, '^.*:', '') = s.id)
      ON CONFLICT (key) DO NOTHING`;
  });
}

export async function maintainSubscriptionJobs(now = new Date()) {
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(72419312)::text`;
    // Repair snapshots include baseline jobs. Do not break a pending undo by
    // removing a job referenced by its snapshot, including during a repair.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(72419319)::text`;
    const control = await tx.quarterControl.findUnique({ where: { id: "global" } });
    if (control?.jobMaintenanceAt && now.getTime() - control.jobMaintenanceAt.getTime() < day) return 0;
    const cutoff = new Date(now.getTime() - 7 * day);
    const currentPrefix = `seasons:${scheduleSlot(now)}:`;
    const removed = await tx.$executeRaw`WITH expired AS (
      SELECT j.key FROM "JobRun" j WHERE j."finishedAt" < ${cutoff}
      AND (j.key LIKE 'seasons:%' OR j.key LIKE 'auto-baseline:%')
      AND j.key NOT LIKE ${`${currentPrefix}%`} AND j.status NOT LIKE 'RUNNING:%'
      AND (j."lockedUntil" IS NULL OR j."lockedUntil" < ${now})
      AND (j.key NOT LIKE 'auto-baseline:%' OR NOT EXISTS (
        SELECT 1 FROM "QuarterRepairLog" l WHERE l."undoneAt" IS NULL AND
        (l.before->'jobs' @> jsonb_build_array(jsonb_build_object('key', j.key))
          OR l.after->'jobs' @> jsonb_build_array(jsonb_build_object('key', j.key)))
      )) ORDER BY j."finishedAt", j.key LIMIT ${batchSize}
    ) DELETE FROM "JobRun" WHERE key IN (SELECT key FROM expired)`;
    // Drain large existing histories in bounded batches on successive ticks;
    // after finishing, wait a day. Restarts preserve this schedule.
    if (removed < batchSize) await tx.quarterControl.upsert({
      where: { id: "global" }, create: { id: "global", jobMaintenanceAt: now }, update: { jobMaintenanceAt: now },
    });
    return removed;
  });
}
