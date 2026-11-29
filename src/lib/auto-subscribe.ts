import { db, type Tx } from "./db";
import { lockSeries } from "./catalog";

async function lockPreference(tx: Tx, userId: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`auto-subscribe:${userId}`}))::text`;
}
async function addSubscription(tx: Tx, userId: string, seriesId: string) {
  const seasons = await tx.season.findMany({
    where: { seriesId },
    select: { sourceId: true },
  });
  const added = await tx.subscription.createMany({
    data: [
      {
        userId,
        seriesId,
        baselineIds: seasons.map((s) => s.sourceId),
        baselineReady: false,
      },
    ],
    skipDuplicates: true,
  });
  if (added.count) {
    const sub = await tx.subscription.findUniqueOrThrow({
      where: { userId_seriesId: { userId, seriesId } },
    });
    await tx.jobRun.createMany({
      data: [{ key: `auto-baseline:${sub.id}:${seriesId}` }],
      skipDuplicates: true,
    });
  }
  return added.count;
}

// Call before creating a short-drama collection. No network request occurs in
// the transaction, and editing an existing collection respects manual opt-out.
export async function autoSubscribeCollection(
  tx: Tx,
  userId: string,
  seasonId: string,
) {
  await lockPreference(tx, userId);
  const user = await tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: { autoSubscribeSeries: true },
  });
  if (!user.autoSubscribeSeries) return;
  if (
    await tx.collection.findUnique({
      where: { userId_seasonId: { userId, seasonId } },
    })
  )
    return;
  const season = await tx.season.findUniqueOrThrow({
    where: { id: seasonId },
    select: { seriesId: true },
  });
  await lockSeries(tx, season.seriesId);
  const current = await tx.season.findUniqueOrThrow({
    where: { id: seasonId },
    select: { seriesId: true },
  });
  if (current.seriesId !== season.seriesId)
    throw new Error("条目所属系列已变化，请刷新后重试");
  await addSubscription(tx, userId, season.seriesId);
}

export async function saveAutoSubscribe(userId: string, enabled: boolean) {
  return db.$transaction(
    async (tx) => {
      await lockPreference(tx, userId);
      const previous = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { autoSubscribeSeries: true },
      });
      await tx.user.update({
        where: { id: userId },
        data: { autoSubscribeSeries: enabled },
      });
      if (!enabled)
        return { message: "已关闭自动订阅，已有订阅保留，可在系列页单独取消" };
      if (previous.autoSubscribeSeries)
        return { message: "自动订阅设置已保存" };
      const collections = await tx.collection.findMany({
        where: { userId },
        select: { season: { select: { seriesId: true } } },
      });
      const ids = [
        ...new Set(collections.map((c) => c.season.seriesId)),
      ].sort();
      for (const id of ids) await lockSeries(tx, id);
      const latest = await tx.collection.findMany({
        where: { userId },
        select: { season: { select: { seriesId: true } } },
      });
      const latestIds = [...new Set(latest.map((c) => c.season.seriesId))];
      if (latestIds.some((id) => !ids.includes(id)))
        throw new Error("收藏的系列关联正在变化，请刷新后重试");
      let added = 0;
      for (const seriesId of latestIds)
        added += await addSubscription(tx, userId, seriesId);
      return {
        message: `已开启自动订阅，现有收藏新增 ${added} 个系列订阅；已有季度基线将在后台建立，不补发历史提醒`,
      };
    },
    { timeout: 30000 },
  );
}
