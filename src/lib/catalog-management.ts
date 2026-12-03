import { db, type Tx } from "./db";
async function lockSeries(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`series:${id}`}))::text`;
}
export async function assertNotBlocked(
  client: Pick<Tx, "catalogBlock">,
  kind: string,
  sourceId: string,
) {
  if (
    await client.catalogBlock.findUnique({
      where: { kind_sourceId: { kind, sourceId } },
    })
  )
    throw new Error("该条目已由管理员删除并停止自动收录");
}
async function removeSeasons(tx: Tx, ids: string[]) {
  const seasons = await tx.season.findMany({ where: { id: { in: ids } } });
  for (const seriesId of [...new Set(seasons.map((s) => s.seriesId))].sort())
    await lockSeries(tx, seriesId);
  for (const s of [...seasons].sort((a, b) =>
    a.sourceId.localeCompare(b.sourceId),
  ))
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`source:${s.sourceId}`}))::text`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(72419311)::text`;
  const sourceIds = seasons.map((s) => s.sourceId),
    seriesIds = [...new Set(seasons.map((s) => s.seriesId))];
  await tx.catalogBlock.createMany({
    data: seasons.map((s) => ({
      kind: "season",
      sourceId: s.sourceId,
      title: s.title,
    })),
    skipDuplicates: true,
  });
  const notices = await tx.notification.findMany({
    where: { seasonId: { in: ids } },
    select: { id: true },
  });
  await tx.mailJob.deleteMany({
    where: { dedupeKey: { in: notices.map((n) => `notification:${n.id}`) } },
  });
  await tx.subscription.deleteMany({ where: { seriesId: { in: seriesIds } } });
  await tx.seasonCandidate.deleteMany({
    where: { sourceId: { in: sourceIds } },
  });
  await tx.catalogJob.deleteMany({
    where: { kind: { in: ["original", "drama", "season-sync", "season-discovery"] }, sourceId: { in: sourceIds } },
  });
  // Schema cascades remove episodes, every user's progress/collections/reviews,
  // notifications, adaptation links and timeline entries together.
  await tx.season.deleteMany({ where: { id: { in: ids } } });
  for (const seriesId of seriesIds) {
    if (!(await tx.season.count({ where: { seriesId } }))) {
      await tx.series.deleteMany({
        where: { OR: [{ id: seriesId }, { mergedIntoId: seriesId }] },
      });
      const jobs = await tx.jobRun.findMany({ select: { key: true } });
      await tx.jobRun.deleteMany({
        where: {
          key: {
            in: jobs
              .filter((j) => j.key.endsWith(`:${seriesId}`))
              .map((j) => j.key),
          },
        },
      });
    }
  }
}
export async function deleteCatalog(
  kind: "season" | "series" | "novel",
  id: string,
  confirmation: string,
) {
  return db.$transaction(
    async (tx) => {
      const target =
        kind === "season"
          ? await tx.season.findUniqueOrThrow({ where: { id } })
          : kind === "series"
            ? await tx.series.findUniqueOrThrow({ where: { id } })
            : await tx.novel.findUniqueOrThrow({ where: { id } });
      if (confirmation !== target.title)
        throw new Error("请输入完整条目名称确认删除");
      if (kind === "novel") {
        const novel = await tx.novel.findUniqueOrThrow({ where: { id } });
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`novel:${novel.sourceId}`}))::text`;
        await tx.catalogBlock.upsert({
          where: { kind_sourceId: { kind: "novel", sourceId: novel.sourceId } },
          create: {
            kind: "novel",
            sourceId: novel.sourceId,
            title: novel.title,
          },
          update: {},
        });
        await tx.catalogJob.deleteMany({
          where: {
            OR: [
              { novelId: id },
              { sourceId: novel.sourceId, kind: { in: ["novel", "mapping"] } },
            ],
          },
        });
        await tx.novel.delete({ where: { id } });
      } else {
        if (kind === "series") await lockSeries(tx, id);
        const ids =
          kind === "season"
            ? [id]
            : (
                await tx.season.findMany({
                  where: { seriesId: id },
                  select: { id: true },
                })
              ).map((s) => s.id);
        await removeSeasons(tx, ids);
        if (kind === "series")
          await tx.series.deleteMany({
            where: { OR: [{ id }, { mergedIntoId: id }] },
          });
      }
      return {
        message: "条目及关联用户记录已删除，相关订阅已取消，自动重新收录已屏蔽",
      };
    },
    { timeout: 30000 },
  );
}
