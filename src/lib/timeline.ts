import { evaluationsHidden } from "./evaluation-privacy";
import { db, type Tx } from "./db";
import type { Prisma } from "@prisma/client";
export const timelineFilters = {
  all: "动态",
  comments: "吐槽",
  collections: "收藏",
  progress: "进度",
  reviews: "日志",
} as const;
export async function recordActivity(
  tx: Tx,
  data: {
    userId: string;
    kind: string;
    label: string;
    seasonId?: string;
    novelId?: string;
    episodeId?: string;
    body?: string;
    rating?: number | null;
  },
) {
  const collection = data.seasonId
    ? await tx.collection.findUnique({
        where: {
          userId_seasonId: { userId: data.userId, seasonId: data.seasonId },
        },
      })
    : data.novelId
      ? await tx.novelCollection.findUnique({
          where: {
            userId_novelId: { userId: data.userId, novelId: data.novelId },
          },
        })
      : null;
  return tx.timelineEvent.create({
    data: {
      ...data,
      body: (data.body || "").slice(0, 2000),
      private: collection?.private || false,
    },
  });
}
export async function getTimeline(
  ownerId: string,
  viewerId: string | undefined,
  filter = "all",
  page = 1,
) {
  const hidden = await evaluationsHidden(ownerId, viewerId);
  const selected = Object.hasOwn(timelineFilters, filter) ? filter : "all";
  const where: Prisma.TimelineEventWhereInput = {
    userId: ownerId,
    ...(hidden
      ? { AND: [{ kind: { notIn: ["COMMENT", "REVIEW"] } }] }
      : {}),
    ...(selected === "comments"
      ? { kind: { in: ["POST", "COMMENT"] } }
      : selected === "collections"
        ? { kind: "COLLECTION" }
        : selected === "progress"
          ? { kind: "PROGRESS" }
          : selected === "reviews"
            ? { kind: "REVIEW" }
            : {}),
    ...(viewerId === ownerId
      ? {}
      : {
          private: false,
          OR: [
            { kind: "POST", seasonId: null, novelId: null },
            {
              season: {
                collections: { some: { userId: ownerId, private: false } },
              },
            },
            {
              novel: {
                collections: { some: { userId: ownerId, private: false } },
              },
            },
          ],
        }),
  };
  const total = await db.timelineEvent.count({ where });
  const pages = Math.max(1, Math.ceil(total / 20));
  const current = Math.min(
    pages,
    Math.max(1, Number.isFinite(page) ? Math.floor(page) : 1),
  );
  const events = await db.timelineEvent.findMany({
    where,
    include: {
      season: { select: { id: true, title: true, cover: true } },
      novel: { select: { id: true, title: true, cover: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (current - 1) * 20,
    take: 20,
  });
  return {
    events: hidden
      ? events.map((event) =>
          event.seasonId || event.novelId
            ? { ...event, rating: null, body: "" }
            : event,
        )
      : events,
    total,
    page: current,
    pages,
    filter: selected,
  };
}
