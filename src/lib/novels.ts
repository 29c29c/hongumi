import { quarterControl, quarterKinds, QuarterPausedError, withQuarterTask } from "./quarter-control";
import { featureEnabled } from "./hongguo-account-rules";
import { archiveCover, archivedCover } from "./cover-archive";
import { evaluationsHidden, redactEvaluation } from "./evaluation-privacy";
import { assertNotBlocked } from "./catalog-management";
import { randomUUID } from "node:crypto";
import { db, type Tx } from "./db";
import {
  appDetail,
  mappedDramas,
  novelDetail,
  invalidateNovelCache,
} from "./fanqie";
import { fanqieId, officialRelations } from "./fanqie-rules";
import { scheduleSlot } from "./rules";

type Client = Pick<Tx, "catalogJob">;
export async function enqueueCatalog(
  client: Client,
  kind: string,
  sourceId: string,
  novelId?: string,
  cycle = "initial",
) {
  const key = `${kind}:${sourceId}:${novelId || ""}:${cycle}`;
  // Empty-update Prisma upserts can use a read/create sequence. Use PostgreSQL
  // ON CONFLICT DO NOTHING so concurrent discoveries never fail with P2002.
  await client.catalogJob.createMany({
    data: [
      {
        kind,
        sourceId,
        novelId,
        key,
      },
    ],
    skipDuplicates: true,
  });
  return client.catalogJob.findUniqueOrThrow({ where: { key } });
}
async function ensureNovel(sourceId: string, restoreBlockId?: string) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`novel:${sourceId}`}))::text`;
    if (restoreBlockId) {
      const removed = await tx.catalogBlock.deleteMany({
        where: { id: restoreBlockId, kind: "novel", sourceId },
      });
      if (!removed.count) throw new Error("屏蔽记录已变化，请刷新后重试");
    }
    await assertNotBlocked(tx, "novel", sourceId);
    await tx.novel.createMany({
      data: [{ sourceId, title: "正在获取小说资料…" }],
      skipDuplicates: true,
    });
    return tx.novel.findUniqueOrThrow({ where: { sourceId } });
  });
}
export async function requestNovel(sourceId: string, restoreBlockId?: string) {
  fanqieId.parse(sourceId);
  invalidateNovelCache(sourceId);
  const novel = await ensureNovel(sourceId, restoreBlockId);
  const job = await enqueueCatalog(
    db,
    "novel",
    sourceId,
    novel.id,
    `manual-${scheduleSlot()}`,
  );
  if (["DONE", "FAILED"].includes(job.status))
    await db.catalogJob.updateMany({
      where: { id: job.id, status: job.status },
      data: {
        status: "PENDING",
        attempts: 0,
        error: null,
        availableAt: new Date(),
      },
    });
  return novel;
}
export async function recordAdaptation(
  novelId: string,
  sourceId: string,
  origin: string,
  seasonId?: string,
) {
  fanqieId.parse(sourceId);
  if (
    await db.catalogBlock.findUnique({
      where: { kind_sourceId: { kind: "season", sourceId } },
    })
  )
    return null;
  // Upsert never changes rejected: manual corrections survive subsequent official syncs.
  const relation = await db.adaptation.upsert({
    where: { novelId_sourceId: { novelId, sourceId } },
    create: { novelId, sourceId, origin, seasonId },
    update: { checkedAt: new Date(), ...(seasonId ? { seasonId } : {}) },
  });
  if (!relation.rejected && !relation.seasonId)
    await enqueueCatalog(db, "drama", sourceId, novelId);
  return relation;
}
export async function saveNovel(
  detail: Awaited<ReturnType<typeof novelDetail>>,
) {
  const { chapters, related: _related, ...values } = detail;
  return db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`novel:${detail.sourceId}`}))::text`;
      await assertNotBlocked(tx, "novel", detail.sourceId);
      const previous = await tx.novel.findUnique({ where: { sourceId: detail.sourceId } });
      const cover = await archivedCover(tx, previous?.cover || "", detail.cover);
      const novel = await tx.novel.upsert({
        where: { sourceId: detail.sourceId },
        create: { ...values, cover, syncedAt: new Date() },
        update: {
          ...values,
          cover,
          title: values.title || undefined,
          sourceStatus: values.sourceStatus || undefined,
          summary: values.summary || undefined,
          author: values.author || undefined,
          latestChapter: values.latestChapter || undefined,
          chapterCount: Math.max(values.chapterCount, previous?.chapterCount || 0),
          wordCount: Math.max(values.wordCount, previous?.wordCount || 0),
          tags: values.tags.length ? values.tags : undefined,
          syncedAt: new Date(),
          syncError: null,
        },
      });
      for (const chapter of chapters)
        await tx.novelChapter.upsert({
          where: {
            novelId_sourceId: { novelId: novel.id, sourceId: chapter.sourceId },
          },
          create: { ...chapter, novelId: novel.id },
          update: { ...chapter, title: chapter.title || undefined },
        });
      return novel;
    },
    { timeout: 30000 },
  );
}
async function runJob(job: {
  kind: string;
  sourceId: string;
  novelId: string | null;
}) {
  if (job.kind === "cover") { await archiveCover(job.sourceId); return; }
  if (job.kind === "season-sync" || job.kind === "season-discovery") {
    const { importSeason, discoverSeries } = await import("./catalog");
    const existing = await db.season.findUnique({ where: { sourceId: job.sourceId } });
    // A stale task must never restore a deleted entry.
    if (!existing) return;
    if (job.kind === "season-discovery") {
      await discoverSeries(existing.seriesId);
      await db.season.updateMany({ where: { id: existing.id }, data: { syncError: null } });
      return;
    }
    const season = await importSeason(job.sourceId, undefined, { discover: false });
    const next = await enqueueCatalog(db, "season-discovery", season.sourceId, undefined, "manual");
    await db.catalogJob.updateMany({
      where: { id: next.id, status: { in: ["DONE", "FAILED"] } },
      data: { status: "PENDING", attempts: 0, error: null, availableAt: new Date() },
    });
    return;
  }
  if (job.kind === "novel") {
    const detail = await novelDetail(job.sourceId);
    const novel = await saveNovel(detail);
    for (const id of detail.related)
      await recordAdaptation(novel.id, id, "official-detail");
    await enqueueCatalog(
      db,
      "mapping",
      novel.sourceId,
      novel.id,
      `sync-${scheduleSlot()}`,
    );
    return;
  }
  if (job.kind === "mapping") {
    if (!job.novelId) throw new Error("缺少小说任务归属");
    for (const id of await mappedDramas(job.sourceId))
      await recordAdaptation(job.novelId, id, "official-mapping");
    return;
  }
  if (job.kind === "original") {
    const detail = await appDetail(job.sourceId);
    if (!["203", "205"].includes(String(detail.genre)))
      throw new Error("该红果 ID 未对应到番茄短剧，需人工核对");
    const season = await db.season.findUniqueOrThrow({
      where: { sourceId: job.sourceId },
    });
    for (const sourceId of officialRelations(detail.related_bookids, ["0"])) {
      const novel = await ensureNovel(sourceId);
      await recordAdaptation(
        novel.id,
        job.sourceId,
        "official-detail",
        season.id,
      );
      await enqueueCatalog(db, "novel", sourceId, novel.id);
    }
    return;
  }
  if (job.kind === "drama") {
    if (!job.novelId) throw new Error("缺少小说任务归属");
    const relation = await db.adaptation.findUniqueOrThrow({
      where: {
        novelId_sourceId: { novelId: job.novelId, sourceId: job.sourceId },
      },
    });
    if (relation.rejected) return;
    const detail = await appDetail(job.sourceId);
    if (!["203", "205"].includes(String(detail.genre)))
      throw new Error("关联 ID 不是可收录短剧");
    const { importSeason } = await import("./catalog");
    // Metadata import deliberately does not notify or group adaptations into seasons.
    const season = await importSeason(job.sourceId, undefined, {
      discover: false,
    });
    await recordAdaptation(
      job.novelId,
      job.sourceId,
      relation.origin,
      season.id,
    );
    return;
  }
  throw new Error("未知目录任务类型");
}
export async function processCatalogJobs(limit = 3) {
  // Lease and completion token prevent overlapping workers from completing each other's job.
  for (let i = 0; i < limit; i++) {
    const token = randomUUID();
    const paused = (await quarterControl()).paused;
    const claimed = await db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "CatalogJob" WHERE
        ((status = 'PENDING' AND "availableAt" <= NOW()) OR (status LIKE 'RUNNING:%' AND "lockedUntil" < NOW()))
        AND (NOT ${paused} OR kind NOT IN ('season-sync', 'season-discovery'))
        ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED`;
      if (!rows[0]) return null;
      return tx.catalogJob.update({
        where: { id: rows[0].id },
        data: {
          status: `RUNNING:${token}`,
          lockedUntil: new Date(Date.now() + 180000),
          attempts: { increment: 1 },
        },
      });
    });
    if (!claimed) break;
    try {
      const execute = async () => {
      if (featureEnabled()) {
        // Account imports enqueue original/novel follow-ups here. Share the account
        // request budget instead of running a second independent metadata queue.
        const { pacedAccount } = await import("./hongguo-account-source");
        await pacedAccount("catalog", () => runJob(claimed));
      } else await runJob(claimed);
      };
      if (quarterKinds.includes(claimed.kind)) await withQuarterTask({ queue: "catalog", id: claimed.id, token: `RUNNING:${token}` }, execute);
      else await execute();
      await db.catalogJob.updateMany({
        where: { id: claimed.id, status: `RUNNING:${token}` },
        data: { status: "DONE", lockedUntil: null, error: null },
      });
    } catch (e) {
      if (e instanceof QuarterPausedError) {
        await db.catalogJob.updateMany({ where: { id: claimed.id, status: `RUNNING:${token}` }, data: { status: "PENDING", lockedUntil: null, attempts: { decrement: 1 }, phase: "暂停，等待继续" } });
        continue;
      }
      const error = e instanceof Error ? e.message : "同步失败";
      await db.catalogJob.updateMany({
        where: { id: claimed.id, status: `RUNNING:${token}` },
        data: {
          status: claimed.attempts >= 3 ? "FAILED" : "PENDING",
          lockedUntil: null,
          error,
          availableAt: new Date(Date.now() + 300000),
        },
      });
      if (["season-sync", "season-discovery"].includes(claimed.kind))
        await db.season.updateMany({
          where: { sourceId: claimed.sourceId },
          data: { syncError: error },
        });
      if (claimed.kind === "novel")
        await db.novel.updateMany({
          where: { sourceId: claimed.sourceId },
          data: { syncError: error },
        });
    }
  }
}
export async function scheduleCatalog() {
  const cycle = `scheduled-${scheduleSlot()}`;
  // One-time backfill is naturally idempotent and never scans the upstream catalogue.
  const seasons = await db.season.findMany({ select: { sourceId: true } });
  for (const s of seasons)
    if (fanqieId.safeParse(s.sourceId).success)
      await enqueueCatalog(db, "original", s.sourceId);
  const novels = await db.novel.findMany({
    select: { id: true, sourceId: true },
  });
  for (const n of novels)
    await enqueueCatalog(db, "novel", n.sourceId, n.id, cycle);
}
export async function novelJobState(novelId: string) {
  const novel = await db.novel.findUniqueOrThrow({ where: { id: novelId } });
  return db.catalogJob.groupBy({
    by: ["status"],
    where: { OR: [{ novelId }, { sourceId: novel.sourceId }] },
    _count: { _all: true },
  });
}
export async function visibleNovelCollection(
  userId: string,
  novelId: string,
  viewerId?: string,
) {
  const [collection, hidden] = await Promise.all([
    db.novelCollection.findFirst({
      where: {
        userId,
        novelId,
        ...(viewerId === userId ? {} : { private: false }),
      },
    }),
    evaluationsHidden(userId, viewerId),
  ]);
  return collection ? redactEvaluation(collection, hidden) : null;
}
