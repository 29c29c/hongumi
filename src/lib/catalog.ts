import { assertNotBlocked } from "./catalog-management";
import { normaliseTags } from "./tags";
import { enqueueCatalog } from "./novels";
import { fanqieId } from "./fanqie-rules";
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import type { Tx } from "./db";
import {
  detailSource,
  seasonCandidates,
  searchSourcePage,
  sourceIdentity,
  type SourceDetail,
  type SourceSeason,
} from "./upstream";
import { matchRelation, normalize, parseSeason, relationBase } from "./rules";
export async function lockSeries(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`series:${id}`}))::text`;
}
export async function saveDetail(
  tx: Tx,
  detail: SourceDetail,
  seriesId?: string,
) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`source:${detail.sourceId}`}))::text`;
  await assertNotBlocked(tx, "season", detail.sourceId);
  const previous = await tx.season.findUnique({
    where: { sourceId: detail.sourceId },
  });
  const parsed = parseSeason(detail.title);
  const tags = normaliseTags(
    (detail.metadata as Record<string, unknown>).category,
    (detail.metadata as Record<string, unknown>).tags,
  );
  if (detail.identity) {
    parsed.base = relationBase(detail.title);
    parsed.number = detail.identity.index;
    parsed.explicit = true;
  }
  if (!seriesId) seriesId = previous?.seriesId;
  if (!seriesId && normalize(detail.producer)) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`series-base:${normalize(parsed.base)}`}))::text`;
    const targets = await tx.series.findMany({
      where: { normalizedTitle: normalize(parsed.base), mergedIntoId: null },
      include: { seasons: true },
    });
    const matches = targets.filter(
      (s) =>
        normalize(s.producer) === normalize(detail.producer) &&
        !s.seasons.some((season) => season.number === parsed.number) &&
        (parsed.explicit ||
          s.seasons.some(
            (season) => season.explicitNumber && season.number > 1,
          )),
    );
    if (matches.length === 1) seriesId = matches[0].id;
  }
  if (!seriesId) {
    const series = await tx.series.create({
      data: {
        title: parsed.base,
        normalizedTitle: normalize(parsed.base),
        producer: detail.producer,
      },
    });
    seriesId = series.id;
  }
  const season = await tx.season.upsert({
    where: { sourceId: detail.sourceId },
    create: { sourceId: detail.sourceId, title: detail.title, seriesId },
    update: seriesId ? { seriesId } : {},
  });
  // Stable episode IDs preserve personal records. Never delete vanished episodes on sync.
  for (const ep of detail.episodes) {
    const byNumber = await tx.episode.findUnique({
      where: { seasonId_number: { seasonId: season.id, number: ep.number } },
    });
    if (byNumber && byNumber.sourceId !== ep.sourceId)
      throw new Error("上游分集编号与已有记录冲突，已保留原有进度");
    await tx.episode.upsert({
      where: {
        seasonId_sourceId: { seasonId: season.id, sourceId: ep.sourceId },
      },
      create: { ...ep, seasonId: season.id },
      update: ep,
    });
  }
  if (fanqieId.safeParse(detail.sourceId).success)
    await enqueueCatalog(tx, "original", detail.sourceId);
  return tx.season.update({
    where: { id: season.id },
    data: {
      title: detail.title,
      summary: detail.summary,
      cover: detail.cover,
      producer: detail.producer || previous?.producer || "",
      number:
        !parsed.explicit && previous?.explicitNumber
          ? previous.number
          : parsed.number,
      explicitNumber: parsed.explicit || Boolean(previous?.explicitNumber),
      episodeCount: detail.episodeCount,
      sourceStatus: detail.status,
      metadata: JSON.parse(JSON.stringify(detail.metadata)),
      tags: tags.length ? tags : previous?.tags || [],
      syncedAt: new Date(),
      syncError: null,
    },
  });
}
export async function importSeason(
  sourceId: string,
  query?: string,
  options: { discover?: boolean; restoreBlockId?: string } = {},
) {
  try {
    if (!options.restoreBlockId) await assertNotBlocked(db, "season", sourceId);
    const detail = await detailSource(sourceId);
    const search = await searchSourcePage(query || detail.title);
    let list = search.items.find((s) => s.sourceId === sourceId);
    // Expanded search can surface a sequel missing from the original query page.
    // Its detail often lacks copyright, so enrich again using its exact title.
    if (!list && query)
      list = (await searchSourcePage(detail.title)).items.find(
        (s) => s.sourceId === sourceId,
      );
    if (list) {
      detail.producer ||= list.producer;
      detail.cover ||= list.cover;
    }
    const season = await db.$transaction(
      async (tx) => {
        if (options.restoreBlockId) {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`source:${sourceId}`}))::text`;
          const removed = await tx.catalogBlock.deleteMany({
            where: {
              id: options.restoreBlockId,
              kind: "season",
              sourceId,
            },
          });
          if (!removed.count) throw new Error("屏蔽记录已变化，请刷新后重试");
        }
        return saveDetail(tx, detail);
      },
      {
        timeout: 30000,
      },
    );
    // Discovery is part of importing, not contingent on a subscription. A source
    // failure must not roll back the imported entry or existing personal records.
    if (options.discover !== false) {
      try {
        await discoverSeries(season.seriesId);
      } catch {
        /* persisted on Series.syncError */
      }
    }
    return season;
  } catch (e) {
    await db.season.updateMany({
      where: { sourceId },
      data: { syncError: e instanceof Error ? e.message : "同步失败" },
    });
    throw e;
  }
}
export async function notifyNewSeason(
  tx: Tx,
  seriesId: string,
  seasonId: string,
) {
  const season = await tx.season.findUniqueOrThrow({ where: { id: seasonId } });
  const subscriptions = await tx.subscription.findMany({
    where: { seriesId, baselineReady: true },
    include: { user: true },
  });
  for (const sub of subscriptions) {
    if (sub.baselineIds.includes(season.sourceId)) continue;
    const eventKey = `season:${season.sourceId}`;
    const existing = await tx.notification.findUnique({
      where: { userId_eventKey: { userId: sub.userId, eventKey } },
    });
    if (existing) continue;
    const title = `你订阅的系列有新季度：《${season.title}》`;
    const n = await tx.notification.create({
      data: { userId: sub.userId, seasonId, eventKey, title },
    });
    if (sub.user.emailNotifications && sub.user.verifiedAt) {
      await tx.mailJob.create({
        data: {
          dedupeKey: `notification:${n.id}`,
          to: sub.user.email,
          subject: title,
          text: `${title}\n${process.env.APP_URL || "http://localhost:3000"}/subject/${season.id}\n可在 Hongumi 设置中关闭邮件提醒。`,
        },
      });
    }
  }
}
export async function discoverSeries(seriesId: string) {
  const series = await db.series.findUniqueOrThrow({
    where: { id: seriesId },
    include: { seasons: true },
  });
  const first = series.seasons[0];
  if (!first) throw new Error("系列没有可查询的季条目");
  try {
    const identity = await sourceIdentity(first.sourceId);
    if (identity) {
      first.number = identity.index;
      series.title = relationBase(first.title);
    }
    const candidates = await seasonCandidates(
      {
        sourceId: first.sourceId,
        title: first.title,
        producer: first.producer,
        cover: first.cover,
        episodeCount: first.episodeCount,
        summary: first.summary,
      },
      series.seasons.map((s) => s.number),
    );
    // Fetch full detail before entering the transaction; do not announce incomplete entries.
    const details = new Map<string, SourceDetail>();
    for (const c of candidates) {
      if (
        await db.catalogBlock.findUnique({
          where: { kind_sourceId: { kind: "season", sourceId: c.sourceId } },
        })
      )
        continue;
      const match = matchRelation(
        identity,
        c.identity,
        series,
        c,
        series.seasons.map((s) => s.number),
      );
      if (
        match.auto &&
        !series.seasons.some((s) => s.sourceId === c.sourceId)
      ) {
        const known = await db.seasonCandidate.findUnique({
          where: { seriesId_sourceId: { seriesId, sourceId: c.sourceId } },
        });
        if (known?.status === "REJECTED") continue;
        const d = await detailSource(c.sourceId);
        d.producer ||= c.producer;
        d.cover ||= c.cover;
        details.set(c.sourceId, d);
      }
    }
    await db.$transaction(
      async (tx) => {
        await lockSeries(tx, seriesId);
        if (identity) {
          await tx.season.update({
            where: { id: first.id },
            data: {
              number: identity.index,
              explicitNumber: true,
              metadata: { ...(first.metadata as object), identity },
            },
          });
          await tx.series.update({
            where: { id: seriesId },
            data: {
              title: series.title,
              normalizedTitle: normalize(series.title),
            },
          });
        }
        const seasons = await tx.season.findMany({ where: { seriesId } });
        await tx.subscription.updateMany({
          where: { seriesId, baselineReady: false },
          data: {
            baselineReady: true,
            baselineIds: [
              ...new Set([
                first.sourceId,
                ...seasons.map((s) => s.sourceId),
                ...candidates.map((c) => c.sourceId),
              ]),
            ],
          },
        });
        for (const c of candidates) {
          if (
            await tx.catalogBlock.findUnique({
              where: {
                kind_sourceId: { kind: "season", sourceId: c.sourceId },
              },
            })
          )
            continue;
          if (seasons.some((s) => s.sourceId === c.sourceId)) continue;
          const known = await tx.seasonCandidate.findUnique({
            where: { seriesId_sourceId: { seriesId, sourceId: c.sourceId } },
          });
          if (known && known.status !== "PENDING") continue;
          const existingSeason = await tx.season.findUnique({
            where: { sourceId: c.sourceId },
          });
          const match = matchRelation(
            identity,
            c.identity,
            series,
            details.get(c.sourceId) || c,
            seasons.map((s) => s.number),
          );
          const candidate = await tx.seasonCandidate.upsert({
            where: { seriesId_sourceId: { seriesId, sourceId: c.sourceId } },
            create: {
              seriesId,
              sourceId: c.sourceId,
              title: c.title,
              producer: c.producer,
              number: c.identity?.index || parseSeason(c.title).number,
              reason: match.reason,
              data: c as unknown as Prisma.InputJsonValue,
            },
            update: {},
          });
          if (
            match.auto &&
            details.has(c.sourceId) &&
            (!existingSeason ||
              existingSeason.seriesId === seriesId ||
              (identity &&
                c.identity?.albumId === identity.albumId &&
                (await tx.season.count({
                  where: { seriesId: existingSeason.seriesId },
                })) === 1))
          ) {
            const season = await saveDetail(
              tx,
              details.get(c.sourceId)!,
              seriesId,
            );
            if (existingSeason && existingSeason.seriesId !== seriesId)
              await transferEmptySeries(tx, existingSeason.seriesId, seriesId);
            seasons.push(season);
            await tx.seasonCandidate.update({
              where: { id: candidate.id },
              data: { status: "APPROVED" },
            });
            await notifyNewSeason(tx, seriesId, season.id);
          } else if (existingSeason && existingSeason.seriesId !== seriesId) {
            await tx.seasonCandidate.update({
              where: { id: candidate.id },
              data: { reason: "条目已属于其他系列，需要管理员确认" },
            });
          }
        }
        await tx.series.update({
          where: { id: seriesId },
          data: { lastCheckedAt: new Date(), syncError: null },
        });
      },
      { timeout: 30000 },
    );
    return [first.sourceId, ...candidates.map((c) => c.sourceId)];
  } catch (e) {
    await db.series.update({
      where: { id: seriesId },
      data: { syncError: e instanceof Error ? e.message : "检查失败" },
    });
    throw e;
  }
}
export async function subscribe(userId: string, seriesId: string) {
  const target = await db.series.findUniqueOrThrow({ where: { id: seriesId } });
  if (target.mergedIntoId)
    throw new Error("系列已合并，请刷新后在新系列页订阅");
  const existing = await db.subscription.findUnique({
    where: { userId_seriesId: { userId, seriesId } },
  });
  if (existing?.baselineReady) return existing;
  const baselineIds = await discoverSeries(seriesId);
  return db.$transaction(async (tx) => {
    await lockSeries(tx, seriesId);
    const current = await tx.series.findUniqueOrThrow({
      where: { id: seriesId },
    });
    if (current.mergedIntoId)
      throw new Error("系列已合并，请刷新后在新系列页订阅");
    const known = await tx.season.findMany({
      where: { seriesId },
      select: { sourceId: true },
    });
    return tx.subscription.upsert({
      where: { userId_seriesId: { userId, seriesId } },
      create: {
        userId,
        seriesId,
        baselineIds: [
          ...new Set([...baselineIds, ...known.map((s) => s.sourceId)]),
        ],
      },
      update: {},
    });
  });
}
export async function transferEmptySeries(
  tx: Tx,
  oldId: string,
  newId: string,
) {
  if (
    oldId === newId ||
    (await tx.season.count({ where: { seriesId: oldId } }))
  )
    return;
  const sources = await tx.season.findMany({
    where: { seriesId: newId },
    select: { sourceId: true },
  });
  const subscriptions = await tx.subscription.findMany({
    where: { seriesId: oldId },
  });
  for (const sub of subscriptions) {
    const existing = await tx.subscription.findUnique({
      where: { userId_seriesId: { userId: sub.userId, seriesId: newId } },
    });
    const baselineIds = [
      ...new Set([
        ...sub.baselineIds,
        ...sources.map((s) => s.sourceId),
        ...(existing?.baselineIds || []),
      ]),
    ];
    const baselineReady = existing?.baselineReady ?? sub.baselineReady;
    const moved = await tx.subscription.upsert({
      where: { userId_seriesId: { userId: sub.userId, seriesId: newId } },
      create: {
        userId: sub.userId,
        seriesId: newId,
        baselineIds,
        baselineReady,
      },
      update: { baselineIds, baselineReady },
    });
    if (!baselineReady)
      await tx.jobRun.createMany({
        data: [{ key: `auto-baseline:${moved.id}:${newId}` }],
        skipDuplicates: true,
      });
  }
  await tx.subscription.deleteMany({ where: { seriesId: oldId } });
  await tx.series.update({
    where: { id: oldId },
    data: { mergedIntoId: newId },
  });
  // Flatten aliases so redirects cannot form long chains.
  await tx.series.updateMany({
    where: { mergedIntoId: oldId },
    data: { mergedIntoId: newId },
  });
}
export async function approveCandidate(id: string, number?: number) {
  const c = await db.seasonCandidate.findUniqueOrThrow({ where: { id } });
  if (c.status !== "PENDING") throw new Error("该候选已处理");
  const detail = await detailSource(c.sourceId);
  detail.producer ||= c.producer;
  return db.$transaction(
    async (tx) => {
      const previous = await tx.season.findUnique({
        where: { sourceId: c.sourceId },
      });
      for (const sid of [
        ...new Set([c.seriesId, ...(previous ? [previous.seriesId] : [])]),
      ].sort())
        await lockSeries(tx, sid);
      const target = await tx.series.findUniqueOrThrow({
        where: { id: c.seriesId },
      });
      if (target.mergedIntoId) throw new Error("目标系列已合并，请刷新后重试");
      const updated = await tx.seasonCandidate.updateMany({
        where: { id, status: "PENDING" },
        data: { status: "APPROVED" },
      });
      if (!updated.count) throw new Error("该候选已处理");
      if (
        number &&
        (await tx.season.findFirst({
          where: {
            seriesId: c.seriesId,
            number,
            sourceId: { not: c.sourceId },
          },
        }))
      )
        throw new Error("该季度编号已被使用，请选择正确编号");
      const season = await saveDetail(tx, detail, c.seriesId);
      if (number)
        await tx.season.update({
          where: { id: season.id },
          data: { number, explicitNumber: true },
        });
      if (previous)
        await transferEmptySeries(tx, previous.seriesId, c.seriesId);
      await notifyNewSeason(tx, c.seriesId, season.id);
      return season;
    },
    { timeout: 30000 },
  );
}
