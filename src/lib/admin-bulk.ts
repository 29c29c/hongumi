import { z } from "zod";
import { db } from "./db";
import { detailSource } from "./upstream";
import { lockSeries, saveDetail, transferEmptySeries, refreshSeriesName } from "./catalog";
import { assertNotBlocked } from "./catalog-management";

export const batchItems = z.preprocess(
  (value) => (typeof value === "string" ? JSON.parse(value) : value),
  z
    .array(
      z.object({
        id: z
          .string()
          .min(1)
          .max(160)
          .regex(/^[\w-]+$/),
        number: z.coerce.number().int().min(1).max(99),
      }),
    )
    .min(1, "请先勾选条目")
    .max(50, "每次最多处理 50 项"),
);

export async function attachSeasons(
  seriesId: string,
  items: z.infer<typeof batchItems>,
) {
  if (new Set(items.map((i) => i.id)).size !== items.length)
    throw new Error("不能重复选择同一作品");
  if (new Set(items.map((i) => i.number)).size !== items.length)
    throw new Error("勾选作品的季度编号不能重复，请修改后重试");
  const target = await db.series.findUniqueOrThrow({ where: { id: seriesId } });
  if (target.mergedIntoId) throw new Error("目标系列已合并，请重新选择");
  const existing = await db.season.findMany({
    where: { sourceId: { in: items.map((i) => i.id) } },
  });
  const known = new Map(existing.map((s) => [s.sourceId, s]));
  const details = new Map<string, Awaited<ReturnType<typeof detailSource>>>();
  for (const item of items) {
    await assertNotBlocked(db, "season", item.id);
    if (!known.has(item.id)) details.set(item.id, await detailSource(item.id));
  }
  await db.$transaction(
    async (tx) => {
      for (const sid of [
        ...new Set([seriesId, ...existing.map((s) => s.seriesId)]),
      ].sort())
        await lockSeries(tx, sid);
      const current = await tx.season.findMany({
        where: { sourceId: { in: items.map((i) => i.id) } },
      });
      if (
        current.length !== existing.length ||
        current.some(
          (s) =>
            s.id !== known.get(s.sourceId)?.id ||
            s.seriesId !== known.get(s.sourceId)?.seriesId,
        )
      )
        throw new Error("条目归属已被其他操作修改，请刷新后重试");
      const liveTarget = await tx.series.findUniqueOrThrow({
        where: { id: seriesId },
      });
      if (liveTarget.mergedIntoId)
        throw new Error("目标系列已合并，请重新选择");
      const conflict = await tx.season.findFirst({
        where: {
          seriesId,
          number: { in: items.map((i) => i.number) },
          sourceId: { notIn: items.map((i) => i.id) },
        },
      });
      if (conflict)
        throw new Error(
          `第 ${conflict.number} 季已被《${conflict.title}》占用，请修改编号`,
        );
      for (const item of [...items].sort((a, b) => a.id.localeCompare(b.id))) {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`source:${item.id}`}))::text`;
        await assertNotBlocked(tx, "season", item.id);
        const season = current.find((s) => s.sourceId === item.id);
        const saved =
          season || (await saveDetail(tx, details.get(item.id)!, seriesId));
        await tx.season.update({
          where: { id: saved.id },
          data: { seriesId, number: item.number, explicitNumber: true },
        });
      }
      await tx.seasonCandidate.updateMany({
        where: {
          sourceId: { in: items.map((i) => i.id) },
          seriesId,
          status: "PENDING",
        },
        data: { status: "APPROVED", reason: "管理员手动关联" },
      });
      await tx.seasonCandidate.updateMany({
        where: {
          sourceId: { in: items.map((i) => i.id) },
          seriesId: { not: seriesId },
          status: "PENDING",
        },
        data: { status: "REJECTED", reason: "管理员已纠正关联" },
      });
      await refreshSeriesName(tx, seriesId);
      for (const oldId of new Set(current.map((s) => s.seriesId)))
        await transferEmptySeries(tx, oldId, seriesId);
    },
    { timeout: 120000 },
  );
  return {
    message: `已将 ${items.length} 部作品关联到《${target.title}》，保留个人记录，不补发通知`,
  };
}
