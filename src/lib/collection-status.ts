import { z } from "zod";
import { autoSubscribeCollection } from "./auto-subscribe";
import { db } from "./db";
import { recordActivity } from "./timeline";
import { statuses } from "./rules";
import { readingStatuses } from "./fanqie-rules";
export async function setCollectionStatus(
  type: "season" | "novel",
  target: string,
  value: unknown,
  userId: string,
) {
  const status = z
    .enum(["WISH", "DOING", "DONE", "ON_HOLD", "DROPPED"])
    .parse(value);
  await db.$transaction(async (tx) => {
    if (type === "novel") {
      const old = await tx.novelCollection.findUnique({
        where: { userId_novelId: { userId, novelId: target } },
      });
      await tx.novelCollection.upsert({
        where: { userId_novelId: { userId, novelId: target } },
        create: { userId, novelId: target, status },
        update: { status },
      });
      if (old?.status !== status)
        await recordActivity(tx, {
          userId,
          novelId: target,
          kind: "COLLECTION",
          label: readingStatuses[status],
        });
    } else {
      await autoSubscribeCollection(tx, userId, target);
      const old = await tx.collection.findUnique({
        where: { userId_seasonId: { userId, seasonId: target } },
      });
      await tx.collection.upsert({
        where: { userId_seasonId: { userId, seasonId: target } },
        create: { userId, seasonId: target, status },
        update: { status },
      });
      if (old?.status !== status)
        await recordActivity(tx, {
          userId,
          seasonId: target,
          kind: "COLLECTION",
          label: statuses[status],
        });
    }
  });
  return { message: "收藏状态已保存" };
}
