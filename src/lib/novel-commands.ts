import { recordActivity } from "./timeline";
import { z } from "zod";
import type { User } from "@prisma/client";
import { db } from "./db";
import { rateLimit } from "./auth";
import { novelInput } from "./fanqie-rules";
import { enqueueCatalog, requestNovel } from "./novels";

const id = z.string().min(1).max(160);
const flag = (v: unknown) => v === true || v === "true" || v === "on";
export async function executeNovel(
  command: string,
  data: Record<string, unknown>,
  user: User,
) {
  if (command === "novel.import" || command === "novel.sync") {
    await rateLimit(`fanqie:${user.id}`, 20, 3600);
    const sourceId =
      command === "novel.sync"
        ? (
            await db.novel.findUniqueOrThrow({
              where: { id: id.parse(data.novelId) },
            })
          ).sourceId
        : novelInput(z.string().min(1).max(4000).parse(data.text));
    const deleted =
      user.role === "ADMIN"
        ? await db.catalogBlock.findUnique({
            where: { kind_sourceId: { kind: "novel", sourceId } },
          })
        : null;
    const novel = await requestNovel(sourceId, deleted?.id);
    return {
      redirect: `/novel/${novel.id}`,
      message: "小说资料和关联剧已加入后台收录队列",
    };
  }
  if (command.startsWith("admin.novel.")) {
    if (user.role !== "ADMIN") throw new Error("需要管理员权限");
    if (command === "admin.novel.retry") {
      const job = await db.catalogJob.findUniqueOrThrow({
        where: { id: id.parse(data.id) },
      });
      if (job.status.startsWith("RUNNING:")) throw new Error("任务仍在执行");
      await db.catalogJob.update({
        where: { id: job.id },
        data: {
          status: "PENDING",
          attempts: 0,
          error: null,
          availableAt: new Date(),
          lockedUntil: null,
        },
      });
      return { message: "已重新排队" };
    }
    if (command === "admin.novel.link") {
      const season = await db.season.findUniqueOrThrow({
        where: { id: id.parse(data.seasonId) },
      });
      const novel = await requestNovel(
        novelInput(z.string().max(4000).parse(data.text)),
      );
      await db.adaptation.upsert({
        where: {
          novelId_sourceId: { novelId: novel.id, sourceId: season.sourceId },
        },
        create: {
          novelId: novel.id,
          sourceId: season.sourceId,
          seasonId: season.id,
          origin: "manual",
        },
        update: {
          seasonId: season.id,
          origin: "manual",
          rejected: false,
          checkedAt: new Date(),
        },
      });
      return { message: "已补充原作关联，小说资料将在后台获取" };
    }
    if (command === "admin.novel.unlink") {
      await db.adaptation.update({
        where: { id: id.parse(data.id) },
        data: {
          rejected: true,
          origin: "manual-rejected",
          checkedAt: new Date(),
        },
      });
      return { message: "已移除关联；后续自动同步不会恢复" };
    }
    throw new Error("未知小说管理操作");
  }
  if (command === "novel.collection" || command === "novel.collection.remove") {
    const novelId = id.parse(data.novelId);
    if (command.endsWith(".remove")) {
      await db.$transaction(async (tx) => {
        await tx.novelProgress.deleteMany({
          where: { userId: user.id, chapter: { novelId } },
        });
        await tx.novelReview.deleteMany({
          where: { userId: user.id, novelId },
        });
        await tx.novelCollection.deleteMany({
          where: { userId: user.id, novelId },
        });
      });
      return { message: "已移除小说收藏、阅读进度和评价" };
    }
    const values = {
      status: z
        .enum(["WISH", "DOING", "DONE", "ON_HOLD", "DROPPED"])
        .parse(data.status),
      private: flag(data.private),
      rating:
        data.rating === "" || data.rating == null
          ? null
          : z.coerce.number().int().min(1).max(10).parse(data.rating),
      comment: z
        .string()
        .max(2000)
        .parse(data.comment || ""),
    };
    await db.$transaction(async (tx) => {
      const old = await tx.novelCollection.findUnique({
        where: { userId_novelId: { userId: user.id, novelId } },
      });
      await tx.novelCollection.upsert({
        where: { userId_novelId: { userId: user.id, novelId } },
        create: { userId: user.id, novelId, ...values },
        update: values,
      });
      if (
        !old ||
        old.status !== values.status ||
        old.rating !== values.rating ||
        old.comment !== values.comment
      )
        await recordActivity(tx, {
          userId: user.id,
          novelId,
          kind: "COLLECTION",
          label: {
            WISH: "想读",
            DOING: "在读",
            DONE: "读过",
            ON_HOLD: "搁置了",
            DROPPED: "抛弃了",
          }[values.status],
          body: values.comment,
          rating: values.rating,
        });
      if (old?.comment && !values.comment)
        await tx.timelineEvent.updateMany({
          where: { userId: user.id, novelId, kind: "COLLECTION" },
          data: { body: "" },
        });
    });
    return { message: "小说收藏已保存" };
  }
  if (
    [
      "novel.progress",
      "novel.progress.until",
      "novel.chapter.comment",
    ].includes(command)
  ) {
    const chapter = await db.novelChapter.findUniqueOrThrow({
      where: { id: id.parse(data.chapterId) },
    });
    await db.$transaction(async (tx) => {
      await tx.novelCollection.upsert({
        where: {
          userId_novelId: { userId: user.id, novelId: chapter.novelId },
        },
        create: { userId: user.id, novelId: chapter.novelId },
        update: {},
      });
      const old = await tx.novelProgress.findUnique({
        where: { userId_chapterId: { userId: user.id, chapterId: chapter.id } },
      });
      let changed = false;
      if (command === "novel.progress.until") {
        const chapters = await tx.novelChapter.findMany({
          where: { novelId: chapter.novelId, number: { lte: chapter.number } },
          select: { id: true },
        });
        const readCount = await tx.novelProgress.count({
          where: {
            userId: user.id,
            chapterId: { in: chapters.map((c) => c.id) },
            read: true,
          },
        });
        changed = readCount !== chapters.length;
        await tx.novelProgress.createMany({
          data: chapters.map((c) => ({
            userId: user.id,
            chapterId: c.id,
            read: true,
          })),
          skipDuplicates: true,
        });
        await tx.novelProgress.updateMany({
          where: {
            userId: user.id,
            chapterId: { in: chapters.map((c) => c.id) },
          },
          data: { read: true },
        });
      } else {
        const values =
          command === "novel.progress"
            ? { read: flag(data.read) }
            : {
                comment: z
                  .string()
                  .max(2000)
                  .parse(data.comment || ""),
              };
        await tx.novelProgress.upsert({
          where: {
            userId_chapterId: { userId: user.id, chapterId: chapter.id },
          },
          create: { userId: user.id, chapterId: chapter.id, ...values },
          update: values,
        });
      }
      if (command === "novel.chapter.comment") {
        if (data.comment && data.comment !== old?.comment)
          await recordActivity(tx, {
            userId: user.id,
            novelId: chapter.novelId,
            episodeId: chapter.id,
            kind: "COMMENT",
            label: `吐槽了第 ${chapter.number} 章`,
            body: String(data.comment),
          });
        if (!data.comment)
          await tx.timelineEvent.deleteMany({
            where: {
              userId: user.id,
              novelId: chapter.novelId,
              episodeId: chapter.id,
              kind: "COMMENT",
            },
          });
      } else if (
        command === "novel.progress.until"
          ? changed
          : (old?.read ?? false) !== flag(data.read)
      )
        await recordActivity(tx, {
          userId: user.id,
          novelId: chapter.novelId,
          kind: "PROGRESS",
          label: `${command === "novel.progress.until" ? "读到了" : flag(data.read) ? "读过" : "撤销已读"}第 ${chapter.number} 章`,
        });
    });
    return {
      message:
        command === "novel.chapter.comment"
          ? "章节吐槽已保存"
          : "阅读进度已更新",
    };
  }
  if (command === "novel.review" || command === "novel.review.remove") {
    const novelId = id.parse(data.novelId);
    if (command.endsWith(".remove")) {
      await db.$transaction([
        db.novelReview.deleteMany({ where: { userId: user.id, novelId } }),
        db.timelineEvent.deleteMany({
          where: { userId: user.id, novelId, kind: "REVIEW" },
        }),
      ]);
      return { redirect: `/novel/${novelId}/reviews` };
    }
    const title = z.string().min(1).max(120).parse(data.title),
      body = z.string().min(1).max(30000).parse(data.body);
    const review = await db.$transaction(async (tx) => {
      await tx.novelCollection.upsert({
        where: { userId_novelId: { userId: user.id, novelId } },
        create: { userId: user.id, novelId },
        update: {},
      });
      const saved = await tx.novelReview.upsert({
        where: { userId_novelId: { userId: user.id, novelId } },
        create: { userId: user.id, novelId, title, body },
        update: { title, body },
      });
      await recordActivity(tx, {
        userId: user.id,
        novelId,
        kind: "REVIEW",
        label: "发表了长评",
        body: title,
      });
      return saved;
    });
    return { redirect: `/novel-review/${review.id}` };
  }
  throw new Error("未知小说操作");
}
