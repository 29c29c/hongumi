import { scheduleCatalog } from "./novels";
import { db } from "./db";
import { discoverSeries } from "./catalog";
import { deliverMail } from "./mail";
import { scheduleSlot } from "./rules";
export async function tick() {
  await deliverMail();
  await scheduleCatalog();
  await db.$transaction(
    async (tx) => {
      const locks = await tx.$queryRaw<
        { locked: boolean }[]
      >`SELECT pg_try_advisory_xact_lock(72419312) AS locked`;
      if (!locks[0]?.locked) return;
      const slot = scheduleSlot();
      const series = await db.series.findMany({
        where: { subscriptions: { some: {} } },
        select: { id: true },
      });
      for (const s of series)
        await tx.jobRun.upsert({
          where: { key: `seasons:${slot}:${s.id}` },
          create: { key: `seasons:${slot}:${s.id}` },
          update: {},
        });
      const pending = await tx.jobRun.findMany({
        where: {
          finishedAt: null,
          attempts: { lt: 3 },
          availableAt: { lte: new Date() },
        },
        orderBy: { startedAt: "asc" },
        take: 50,
      });
      for (const job of pending) {
        const seriesId = job.key.split(":").at(-1)!;
        if (!(await db.subscription.count({ where: { seriesId } }))) {
          await tx.jobRun.update({
            where: { key: job.key },
            data: { finishedAt: new Date(), error: "已无订阅者，跳过" },
          });
          continue;
        }
        try {
          await discoverSeries(seriesId);
          await tx.jobRun.update({
            where: { key: job.key },
            data: {
              finishedAt: new Date(),
              attempts: { increment: 1 },
              error: null,
            },
          });
        } catch (e) {
          const attempts = job.attempts + 1;
          await tx.jobRun.update({
            where: { key: job.key },
            data: {
              attempts,
              error: e instanceof Error ? e.message : "检查失败",
              availableAt: new Date(Date.now() + 5 * 60_000),
              finishedAt: attempts >= 3 ? new Date() : null,
            },
          });
        }
      }
    },
    { timeout: 1800000 },
  );
  await db.rateLimit.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await db.authToken.deleteMany({ where: { expiresAt: { lt: new Date() } } });
}
