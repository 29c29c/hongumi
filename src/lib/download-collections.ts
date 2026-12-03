import type { Prisma } from "@prisma/client";
import { db } from "./db";

export async function downloadCollections(userId: string, params: URLSearchParams) {
  const limit = Math.max(1, Math.min(100, Math.floor(Number(params.get("limit")) || 100)));
  const cursor = params.get("cursor");
  let after: Prisma.CollectionWhereInput = {};
  if (cursor) {
    if (cursor.length > 1024) throw new Error("分页游标无效");
    let value: { time?: unknown; id?: unknown };
    try { value = JSON.parse(Buffer.from(cursor, "base64url").toString()); }
    catch { throw new Error("分页游标无效"); }
    if (!value || typeof value.id !== "string" || value.id.length > 160 ||
      typeof value.time !== "string" || !Number.isFinite(Date.parse(value.time)))
      throw new Error("分页游标无效");
    const time = new Date(value.time);
    after = { OR: [{ collectedAt: { lt: time } }, { collectedAt: time, id: { gt: value.id } }] };
  }
  const rows = await db.collection.findMany({
    where: { userId, ...after }, take: limit + 1,
    orderBy: [{ collectedAt: "desc" }, { id: "asc" }],
    select: { id: true, seasonId: true, status: true, collectedAt: true, collectedAtSource: true,
      season: { select: { sourceId: true, title: true, cover: true, episodeCount: true } } },
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(({ season, ...row }) => ({ ...row, ...season })),
    nextCursor: rows.length > limit && last
      ? Buffer.from(JSON.stringify({ time: last.collectedAt.toISOString(), id: last.id })).toString("base64url") : null,
  };
}
