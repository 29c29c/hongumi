import { evaluationsHidden, redactEvaluation } from "./evaluation-privacy";
import type { Prisma, WatchStatus } from "@prisma/client";
import { db } from "./db";
import { statuses } from "./rules";

export const profileStatusOrder: WatchStatus[] = [
  "DOING",
  "DONE",
  "WISH",
  "ON_HOLD",
  "DROPPED",
];
export type ProfileFilter = WatchStatus | "ALL";
export type ProfileSort = "updated" | "rating" | "title";
export const profilePageSize = 20;
// Next may provide percent-encoded dynamic segments; valid account names never
// contain percent signs, so decoding once also supports already-decoded names.
export function profileName(raw: string) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
export function profileOptions(input: {
  status?: string;
  sort?: string;
  page?: string;
}) {
  const status: ProfileFilter | undefined =
    input.status === "ALL"
      ? "ALL"
      : input.status && Object.hasOwn(statuses, input.status)
        ? (input.status as WatchStatus)
        : undefined;
  const sort: ProfileSort =
    input.sort === "rating" || input.sort === "title" ? input.sort : "updated";
  const requestedPage = Number(input.page);
  const page = Number.isFinite(requestedPage)
    ? Math.max(1, Math.min(10000, Math.floor(requestedPage)))
    : 1;
  return { status, sort, page };
}

export async function getProfileCollections(
  ownerId: string,
  viewerId: string | undefined,
  options: ReturnType<typeof profileOptions>,
) {
  const hidden = await evaluationsHidden(ownerId, viewerId);
  const scope: Prisma.CollectionWhereInput = {
    userId: ownerId,
    ...(viewerId === ownerId ? {} : { private: false }),
  };
  const [groups, rating] = await Promise.all([
    db.collection.groupBy({
      by: ["status"],
      where: scope,
      _count: { _all: true },
    }),
    db.collection.aggregate({
      where: {
        ...scope,
        ...(hidden ? { user: { privateEvaluations: false } } : {}),
        rating: { not: null },
      },
      _avg: { rating: true },
      _count: { _all: true },
    }),
  ]);
  const counts = Object.fromEntries(
    Object.keys(statuses).map((status) => [status, 0]),
  ) as Record<WatchStatus, number>;
  for (const group of groups) counts[group.status] = group._count._all;
  const total = groups.reduce((sum, group) => sum + group._count._all, 0);
  const filteredTotal =
    options.status && options.status !== "ALL" ? counts[options.status] : total;
  const pageCount = Math.max(1, Math.ceil(filteredTotal / profilePageSize));
  const page = Math.min(options.page, pageCount);
  const orderBy: Prisma.CollectionOrderByWithRelationInput[] =
    options.sort === "rating" && !hidden
      ? [
          { rating: { sort: "desc", nulls: "last" } },
          { updatedAt: "desc" },
          { id: "asc" },
        ]
      : options.sort === "title"
        ? [{ season: { title: "asc" } }, { id: "asc" }]
        : [{ updatedAt: "desc" }, { id: "asc" }];
  const include = { season: true } as const;
  const sections = options.status
    ? [
        {
          status: options.status,
          items: await db.collection.findMany({
            where: {
              ...scope,
              ...(options.status !== "ALL" ? { status: options.status } : {}),
            },
            include,
            orderBy,
            take: profilePageSize,
            skip: (page - 1) * profilePageSize,
          }),
        },
      ]
    : await Promise.all(
        profileStatusOrder.map(async (status) => ({
          status,
          items: await db.collection.findMany({
            where: { ...scope, status },
            include,
            orderBy,
            take: 4,
          }),
        })),
      );
  const seasonIds = sections.flatMap((section) =>
    section.items.map((item) => item.seasonId),
  );
  // Both supplementary queries are bounded by visible collection IDs, so private
  // reviews and progress cannot leak through counts, previews or sorting.
  const [progress, reviews] = seasonIds.length
    ? await Promise.all([
        db.episode.groupBy({
          by: ["seasonId"],
          where: {
            seasonId: { in: seasonIds },
            progress: { some: { userId: ownerId, watched: true } },
          },
          _count: { _all: true },
        }),
        hidden
          ? Promise.resolve([])
          : db.review.findMany({
              where: { userId: ownerId, seasonId: { in: seasonIds } },
              select: { id: true, seasonId: true, title: true, body: true },
            }),
      ])
    : [[], []];
  return {
    counts,
    total,
    filteredTotal,
    page,
    pageCount,
    ratingCount: rating._count._all,
    averageRating: rating._avg.rating,
    evaluationsPrivate: hidden,
    sections: sections.map((section) => ({
      ...section,
      items: section.items.map((item) => ({
        ...redactEvaluation(item, hidden),
        watched:
          progress.find((p) => p.seasonId === item.seasonId)?._count._all || 0,
        review: reviews.find((r) => r.seasonId === item.seasonId),
      })),
    })),
  };
}
