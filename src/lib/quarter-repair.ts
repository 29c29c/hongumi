import { createHash } from "node:crypto";
import { db, type Tx } from "./db";
import type { Prisma } from "@prisma/client";
import { lockSeries, transferEmptySeries, refreshSeriesName } from "./catalog";
import { assertNotBlocked } from "./catalog-management";
import { localIdentity, repairGroups, preferredTarget, assessRepair, type RepairEvidence, type RepairSeries } from "./quarter-repair-rules";
export function fingerprint(value: unknown): string {
  const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canonical(x)])) : v;
  return createHash("sha256").update(JSON.stringify(canonical(JSON.parse(JSON.stringify(value))))).digest("hex");
}
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
async function evidenceFor(client: Tx | typeof db, ids?: string[]): Promise<RepairEvidence> {
  const series: RepairSeries[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.series.findMany({ where: { mergedIntoId: null, ...(ids ? { id: { in: ids } } : {}) }, include: { seasons: { orderBy: { id: "asc" } } }, orderBy: { id: "asc" }, take: 200, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
    for (const s of page) series.push({ id: s.id, title: s.title, producer: s.producer, createdAt: s.createdAt.toISOString(), seasons: s.seasons.map(x => ({ id: x.id, sourceId: x.sourceId, seriesId: x.seriesId, title: x.title, producer: x.producer, number: x.number, explicitNumber: x.explicitNumber, ...(localIdentity(x.metadata) ? { identity: localIdentity(x.metadata) } : {}) })) });
    cursor = page.length === 200 ? page.at(-1)!.id : undefined;
  } while (cursor);
  const rejected = await client.seasonCandidate.findMany({ where: { status: "REJECTED", ...(ids ? { seriesId: { in: ids } } : {}) }, select: { seriesId: true, sourceId: true }, orderBy: [{ seriesId: "asc" }, { sourceId: "asc" }] });
  return { series, rejected };
}
export async function scanQuarterRepairs() {
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(72419319)::text`;
    const all = await evidenceFor(tx);
    await tx.quarterRepair.updateMany({ where: { status: "PENDING" }, data: { status: "STALE" } });
    let count = 0;
    for (const series of repairGroups(all.series)) {
      const seriesIds = series.map(s => s.id);
      const evidence = { series, rejected: all.rejected.filter(r => seriesIds.includes(r.seriesId)) };
      const targetId = preferredTarget(series), assessment = assessRepair(evidence, targetId);
      await tx.quarterRepair.upsert({ where: { fingerprint: fingerprint(evidence) }, create: { fingerprint: fingerprint(evidence), evidence: json(evidence), seriesIds, targetId, ...assessment }, update: {} });
      await tx.quarterRepair.updateMany({ where: { fingerprint: fingerprint(evidence), status: { in: ["STALE", "UNDONE"] } }, data: { status: "PENDING" } });
      count++;
    }
    return { message: `本地扫描完成：发现 ${count} 组可能关联的系列；未访问上游。`, redirect: "/admin?panel=series#quarter-repair" };
  }, { isolationLevel: "RepeatableRead", timeout: 120000 });
}
async function snapshot(tx: Tx, seriesIds: string[], sourceIds: string[]) {
  return json({
    series: await tx.series.findMany({ where: { OR: [{ id: { in: seriesIds } }, { mergedIntoId: { in: seriesIds } }] }, orderBy: { id: "asc" } }),
    seasons: await tx.season.findMany({ where: { seriesId: { in: seriesIds } }, select: { id: true, sourceId: true, seriesId: true, title: true, producer: true, number: true, explicitNumber: true, metadata: true }, orderBy: { id: "asc" } }),
    subscriptions: await tx.subscription.findMany({ where: { seriesId: { in: seriesIds } }, orderBy: { id: "asc" } }),
    candidates: await tx.seasonCandidate.findMany({ where: { OR: [{ seriesId: { in: seriesIds } }, { sourceId: { in: sourceIds } }] }, orderBy: { id: "asc" } }),
    jobs: await tx.jobRun.findMany({ where: { key: { startsWith: "auto-baseline:" }, OR: seriesIds.map(id => ({ key: { endsWith: `:${id}` } })) }, orderBy: { key: "asc" } }),
  });
}
export async function applyQuarterRepair(actorId: string, repairId: string, targetId: string, items: { id: string; number: number }[]) {
  if (!items.length || items.length > 99 || new Set(items.map(i => i.id)).size !== items.length || items.some(i => !Number.isInteger(i.number) || i.number < 1 || i.number > 99)) throw new Error("请选择条目并填写 1–99 的唯一季号");
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(72419319)::text`;
    const repair = await tx.quarterRepair.findUniqueOrThrow({ where: { id: repairId } });
    if (repair.status !== "PENDING") throw new Error("该建议已处理，请重新扫描");
    for (const sid of [...repair.seriesIds].sort()) await lockSeries(tx, sid);
    const current = await evidenceFor(tx, repair.seriesIds);
    if (fingerprint(current) !== repair.fingerprint) throw new Error("扫描证据或归属已变化，请重新扫描");
    const all = current.series.flatMap(s => s.seasons);
    if (items.some(i => !all.some(s => s.id === i.id)) || !items.some(i => all.find(s => s.id === i.id)!.seriesId !== targetId)) throw new Error("请选择需要移入目标系列的本地条目");
    const assessment = assessRepair(current, targetId, items);
    if (assessment.level === "CONFLICT") throw new Error(assessment.reason);
    for (const s of [...all].sort((a, b) => a.sourceId.localeCompare(b.sourceId))) {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`source:${s.sourceId}`}))::text`;
      await assertNotBlocked(tx, "season", s.sourceId);
    }
    // Re-read after source locks so background metadata writes cannot evade the stale check.
    if (fingerprint(await evidenceFor(tx, repair.seriesIds)) !== repair.fingerprint) throw new Error("条目资料已变化，请重新扫描");
    const sources = all.map(s => s.sourceId), before = await snapshot(tx, repair.seriesIds, sources);
    for (const item of items) await tx.season.update({ where: { id: item.id }, data: { seriesId: targetId, number: item.number, explicitNumber: true } });
    const movedSources = all.filter(s => items.some(i => i.id === s.id)).map(s => s.sourceId);
    await tx.seasonCandidate.updateMany({ where: { sourceId: { in: movedSources }, status: "PENDING", seriesId: targetId }, data: { status: "APPROVED", reason: "管理员本地季度修复" } });
    await tx.seasonCandidate.updateMany({ where: { sourceId: { in: movedSources }, status: "PENDING", seriesId: { not: targetId } }, data: { status: "REJECTED", reason: "管理员本地季度修复至其他系列" } });
    await refreshSeriesName(tx, targetId);
    for (const sid of [...new Set(all.filter(s => items.some(i => i.id === s.id)).map(s => s.seriesId))].filter(id => id !== targetId)) { await transferEmptySeries(tx, sid, targetId); await refreshSeriesName(tx, sid); }
    // Existing subscribers must regard this repair as history, even if their baseline was already ready.
    const targetSources = await tx.season.findMany({ where: { seriesId: targetId }, select: { sourceId: true } });
    for (const sub of await tx.subscription.findMany({ where: { seriesId: targetId } }))
      await tx.subscription.update({ where: { id: sub.id }, data: { baselineIds: [...new Set([...sub.baselineIds, ...targetSources.map(s => s.sourceId)])] } });
    const after = await snapshot(tx, repair.seriesIds, sources);
    await tx.quarterRepairLog.create({ data: { actorId, repairId, before, after } });
    await tx.quarterRepair.update({ where: { id: repairId }, data: { status: "APPLIED" } });
    return { message: `已完成本地关联，保留个人记录，不补发通知。可在操作记录中撤销。` };
  }, { isolationLevel: "Serializable", timeout: 120000 }).catch(e => {
    if ((e as { code?: string }).code === "P2034") throw new Error("相关数据正被其他操作修改，请刷新并重新扫描后重试");
    throw e;
  });
}
export async function ignoreQuarterRepair(id: string) {
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(72419319)::text`;
    const result = await tx.quarterRepair.updateMany({ where: { id, status: "PENDING" }, data: { status: "IGNORED" } });
    if (!result.count) throw new Error("该建议已处理");
    return { message: "已忽略；证据不变时不再推荐。" };
  });
}
export async function undoQuarterRepair(actorId: string, id: string) {
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(72419319)::text`;
    const log = await tx.quarterRepairLog.findUniqueOrThrow({ where: { id } });
    if (log.undoneAt) throw new Error("该操作已撤销");
    const before = log.before as unknown as Snapshot, after = log.after as unknown as Snapshot;
    const ids = before.series.filter(s => !s.mergedIntoId).map(s => s.id), sources = before.seasons.map(s => s.sourceId);
    for (const sid of [...ids].sort()) await lockSeries(tx, sid);
    for (const source of [...sources].sort()) await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`source:${source}`}))::text`;
    if (fingerprint(await snapshot(tx, ids, sources)) !== fingerprint(after)) throw new Error("关联后的数据已被修改，无法安全撤销，请人工处理");
    for (const s of before.series) await tx.series.update({ where: { id: s.id }, data: { title: s.title, normalizedTitle: s.normalizedTitle, producer: s.producer, mergedIntoId: s.mergedIntoId } });
    for (const s of before.seasons) await tx.season.update({ where: { id: s.id }, data: { seriesId: s.seriesId, number: s.number, explicitNumber: s.explicitNumber } });
    await tx.subscription.deleteMany({ where: { seriesId: { in: ids } } });
    if (before.subscriptions.length) await tx.subscription.createMany({ data: before.subscriptions.map(s => ({ ...s, createdAt: new Date(s.createdAt) })) });
    await tx.seasonCandidate.deleteMany({ where: { OR: [{ seriesId: { in: ids } }, { sourceId: { in: sources } }] } });
    if (before.candidates.length) await tx.seasonCandidate.createMany({ data: before.candidates.map(s => ({ ...s, data: s.data as Prisma.InputJsonValue, createdAt: new Date(s.createdAt) })) });
    await tx.jobRun.deleteMany({ where: { key: { in: after.jobs.map(j => j.key) } } });
    if (before.jobs.length) await tx.jobRun.createMany({ data: before.jobs.map(j => ({ ...j, startedAt: new Date(j.startedAt), availableAt: new Date(j.availableAt), finishedAt: j.finishedAt ? new Date(j.finishedAt) : null, lockedUntil: j.lockedUntil ? new Date(j.lockedUntil) : null })) });
    await tx.quarterRepairLog.update({ where: { id }, data: { undoneAt: new Date(), undoneBy: actorId } });
    await tx.quarterRepair.update({ where: { id: log.repairId }, data: { status: "UNDONE" } });
    return { message: "已撤销本次关联；个人收藏、进度和评价保留。" };
  }, { isolationLevel: "Serializable", timeout: 120000 }).catch(e => {
    if ((e as { code?: string }).code === "P2034") throw new Error("相关数据正被其他操作修改，请刷新并重新扫描后重试");
    throw e;
  });
}
type Snapshot = {
  series: import("@prisma/client").Series[];
  seasons: Pick<import("@prisma/client").Season, "id" | "sourceId" | "seriesId" | "title" | "producer" | "number" | "explicitNumber" | "metadata">[];
  subscriptions: import("@prisma/client").Subscription[];
  candidates: import("@prisma/client").SeasonCandidate[];
  jobs: import("@prisma/client").JobRun[];
};
