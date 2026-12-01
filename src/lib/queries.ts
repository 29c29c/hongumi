import { db } from "./db";
import {
  evaluationsHidden,
  publicEvaluationUser,
  redactEvaluation,
} from "./evaluation-privacy";
export async function visibleCollection(
  userId: string,
  seasonId: string,
  viewerId?: string,
) {
  const [collection, hidden] = await Promise.all([
    db.collection.findFirst({
      where: {
        userId,
        seasonId,
        ...(viewerId === userId ? {} : { private: false }),
      },
    }),
    evaluationsHidden(userId, viewerId),
  ]);
  return collection ? redactEvaluation(collection, hidden) : null;
}
export function publicCollectionWhere(seasonId: string) {
  return { seasonId, private: false, user: publicEvaluationUser };
}
export async function publicReviews(seasonId: string) {
  return db.review.findMany({
    where: {
      seasonId,
      user: {
        ...publicEvaluationUser,
        collections: { some: { seasonId, private: false } },
      },
    },
    include: { user: { select: { username: true, id: true } } },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
}
