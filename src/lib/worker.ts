import { randomUUID } from "node:crypto";
import { scheduleCoverArchives } from "./cover-archive";
import { scheduleHongguoSeasonSync } from "./hongguo-account";
import { scheduleCatalog } from "./novels";
import { db } from "./db";
import { discoverSeries } from "./catalog";
import { deliverMail } from "./mail";
import { scheduleSlot } from "./rules";
import { quarterHeartbeat, quarterControl, QuarterPausedError, withQuarterTask } from "./quarter-control";
export async function tick() {
  await quarterHeartbeat();
  await scheduleCoverArchives();
  await scheduleHongguoSeasonSync();
  await deliverMail();
  await scheduleCatalog();
  const slot = scheduleSlot();
  const series = await db.series.findMany({ where: { mergedIntoId: null, subscriptions: { some: {} } }, select: { id: true } });
  await db.jobRun.createMany({ data: series.map(s => ({ key: `seasons:${slot}:${s.id}` })), skipDuplicates: true });
  const outcomes = new Map<string, string | null>();
  for (let i = 0; i < 50 && !(await quarterControl()).paused; i++) {
    const token = `RUNNING:${randomUUID()}`;
    const job = await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(72419312)::text`;
      const rows = await tx.$queryRaw<{ key: string }[]>`SELECT j.key FROM "JobRun" j WHERE j."finishedAt" IS NULL AND j.attempts < 3 AND j."availableAt" <= NOW()
        AND (j.key LIKE 'seasons:%' OR j.key LIKE 'auto-baseline:%')
        AND (j.status NOT LIKE 'RUNNING:%' OR j."lockedUntil" < NOW())
        AND NOT EXISTS (SELECT 1 FROM "JobRun" active WHERE active.key <> j.key AND active.status LIKE 'RUNNING:%' AND active."lockedUntil" > NOW() AND regexp_replace(active.key, '^.*:', '') = regexp_replace(j.key, '^.*:', ''))
        ORDER BY j."startedAt", j.key LIMIT 1 FOR UPDATE OF j SKIP LOCKED`;
      if (!rows[0]) return null;
      return tx.jobRun.update({ where: { key: rows[0].key }, data: { status: token, lockedUntil: new Date(Date.now() + 180000) } });
    });
    if (!job) break;
    const seriesId = job.key.split(":").at(-1)!;
    try {
      const subscribed = await db.subscription.count({ where: { seriesId, ...(job.key.startsWith("auto-baseline:") ? { baselineReady: false } : {}) } });
      if (subscribed) await withQuarterTask({ queue: "subscription", id: job.key, token }, async () => {
        if (!outcomes.has(seriesId)) { await discoverSeries(seriesId); outcomes.set(seriesId, null); }
        else if (outcomes.get(seriesId)) throw new Error(outcomes.get(seriesId)!);
      });
      await db.jobRun.updateMany({ where: { key: job.key, status: token }, data: { status: "DONE", lockedUntil: null, finishedAt: new Date(), attempts: { increment: 1 }, error: null, phase: subscribed ? "完成" : "订阅已取消或基线已建立，跳过" } });
    } catch (e) {
      if (e instanceof QuarterPausedError) {
        await db.jobRun.updateMany({ where: { key: job.key, status: token }, data: { status: "PENDING", lockedUntil: null, phase: "暂停，等待继续" } });
        break;
      }
      const error = e instanceof Error ? e.message : "检查失败";
      outcomes.set(seriesId, error);
      const attempts = job.attempts + 1;
      await db.jobRun.updateMany({ where: { key: job.key, status: token }, data: { attempts, status: attempts >= 3 ? "FAILED" : "PENDING", lockedUntil: null, error, availableAt: new Date(Date.now() + 300000), finishedAt: attempts >= 3 ? new Date() : null } });
    }
  }
  await db.rateLimit.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await db.authToken.deleteMany({ where: { expiresAt: { lt: new Date() } } });
}
