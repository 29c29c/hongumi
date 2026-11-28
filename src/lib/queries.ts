import { db } from "./db";
export async function visibleCollection(
  userId: string,
  seasonId: string,
  viewerId?: string,
) {
  return db.collection.findFirst({
    where: {
      userId,
      seasonId,
      ...(viewerId === userId ? {} : { private: false }),
    },
  });
}
export function publicCollectionWhere(seasonId: string) {
  return { seasonId, private: false };
}
export async function publicReviews(seasonId: string) {
  return db.review.findMany({
    where: {
      seasonId,
      user: { collections: { some: { seasonId, private: false } } },
    },
    include: { user: { select: { username: true, id: true } } },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
}
