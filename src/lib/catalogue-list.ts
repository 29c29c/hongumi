import { Prisma } from "@prisma/client";
import { db } from "./db";
import { selectedTag } from "./tags";
export type CatalogueType = "season" | "novel";
export type CatalogueSort = "latest" | "hot" | "rating";
export function catalogueOptions(input: { sort?: string; page?: string }) {
  const requested = Number(input.page);
  return {
    sort: (input.sort === "hot" || input.sort === "rating"
      ? input.sort
      : "latest") as CatalogueSort,
    page: Number.isFinite(requested)
      ? Math.max(1, Math.min(10000, Math.floor(requested)))
      : 1,
  };
}
export async function getCatalogue(
  type: CatalogueType,
  options: { sort: CatalogueSort; page: number; q?: string; tag?: string },
  viewerId?: string,
) {
  const novel = type === "novel",
    q = (options.q || "").trim().slice(0, 120);
  const table = novel ? Prisma.sql`"Novel"` : Prisma.sql`"Season"`;
  const collection = novel
    ? Prisma.sql`"NovelCollection"`
    : Prisma.sql`"Collection"`;
  const fk = novel ? Prisma.sql`"novelId"` : Prisma.sql`"seasonId"`;
  const tag = selectedTag(options.tag);
  const conditions: Prisma.Sql[] = [];
  if (q)
    conditions.push(
      Prisma.sql`(strpos(lower(s.title),lower(${q}))>0 ${novel ? Prisma.sql`OR strpos(lower(s.author),lower(${q}))>0` : Prisma.empty})`,
    );
  if (tag) conditions.push(Prisma.sql`s.tags @> ARRAY[${tag}]::text[]`);
  const filter = conditions.length
    ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}`
    : Prisma.empty;
  const [count] = await db.$queryRaw<{ total: number }[]>(
    Prisma.sql`SELECT COUNT(*)::int AS total FROM ${table} s ${filter}`,
  );
  const total = count.total,
    pages = Math.max(1, Math.ceil(total / 20)),
    page = Math.min(
      pages,
      Math.max(1, Number.isFinite(options.page) ? Math.floor(options.page) : 1),
    );
  const order =
    options.sort === "hot"
      ? Prisma.sql`COALESCE(a.heat,0) DESC, s."createdAt" DESC, s.id DESC`
      : options.sort === "rating"
        ? Prisma.sql`a.score DESC NULLS LAST, COALESCE(a.votes,0) DESC, COALESCE(a.heat,0) DESC, s."createdAt" DESC, s.id DESC`
        : Prisma.sql`s."createdAt" DESC, s.id DESC`;
  const stats = await db.$queryRaw<
    { id: string; heat: number; votes: number; score: number | null }[]
  >(Prisma.sql`
    SELECT s.id,COALESCE(a.heat,0)::int AS heat,COALESCE(a.votes,0)::int AS votes,a.score::float8 AS score
    FROM ${table} s LEFT JOIN (
      SELECT c.${fk} AS id,COUNT(*) AS heat,
        COUNT(c.rating) FILTER (WHERE NOT u."privateEvaluations") AS votes,
        AVG(c.rating) FILTER (WHERE NOT u."privateEvaluations") AS score
      FROM ${collection} c JOIN "User" u ON u.id=c."userId"
      WHERE c.private=false GROUP BY c.${fk}
    ) a ON a.id=s.id ${filter} ORDER BY ${order} LIMIT 20 OFFSET ${(page - 1) * 20}`);
  const ids = stats.map((s) => s.id);
  const [entries, own] = await Promise.all([
    novel
      ? db.novel.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            title: true,
            cover: true,
            summary: true,
            tags: true,
            author: true,
            chapterCount: true,
            createdAt: true,
          },
        })
      : db.season.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            title: true,
            cover: true,
            summary: true,
            tags: true,
            producer: true,
            episodeCount: true,
            createdAt: true,
          },
        }),
    viewerId
      ? novel
        ? db.novelCollection.findMany({
            where: { userId: viewerId, novelId: { in: ids } },
            select: { novelId: true, status: true, private: true },
          })
        : db.collection.findMany({
            where: { userId: viewerId, seasonId: { in: ids } },
            select: { seasonId: true, status: true, private: true },
          })
      : Promise.resolve([]),
  ]);
  const rows = stats.flatMap((stat, index) => {
    const entry = entries.find((e) => e.id === stat.id);
    if (!entry) return [];
    const personal = own.find(
      (c) => ("novelId" in c ? c.novelId : c.seasonId) === entry.id,
    );
    return [
      {
        ...stat,
        ...entry,
        rank: (page - 1) * 20 + index + 1,
        meta:
          "author" in entry
            ? `${entry.author || "作者暂无"} / ${entry.chapterCount || "暂无"} 章`
            : `${entry.episodeCount || "暂无"} 集 / ${entry.producer || "制作方暂无"}`,
        status: personal?.status,
        private: personal?.private || false,
      },
    ];
  });
  return { rows, total, pages, page };
}

export async function getCatalogueTags(type: CatalogueType) {
  const table = type === "novel" ? Prisma.sql`"Novel"` : Prisma.sql`"Season"`;
  return db.$queryRaw<{ tag: string; count: number }[]>(Prisma.sql`
    SELECT tag,COUNT(*)::int AS count FROM ${table} s
    CROSS JOIN LATERAL (SELECT DISTINCT unnest(s.tags) AS tag) labels
    GROUP BY tag ORDER BY count DESC,tag ASC`);
}
