import { executeNovel } from "./novel-commands";
import { z } from "zod";
import type { User } from "@prisma/client";
import { db } from "./db";
import {
  checkPassword,
  hash,
  newSession,
  passwordHash,
  queueAuthMail,
  rateLimit,
  secret,
} from "./auth";
import {
  approveCandidate,
  discoverSeries,
  importSeason,
  lockSeries,
  subscribe,
  transferEmptySeries,
} from "./catalog";
import { resolveShare } from "./upstream";
const id = z.string().min(1).max(160);
const email = z
  .email()
  .max(254)
  .transform((s) => s.toLowerCase().trim());
const password = z.string().min(12, "密码至少 12 位").max(128);
const flag = (v: unknown) => v === true || v === "true" || v === "on";
export type CommandResult = {
  message?: string;
  redirect?: string;
  session?: Awaited<ReturnType<typeof newSession>>;
  logout?: boolean;
  invitation?: string;
};
export async function execute(
  command: string,
  data: Record<string, unknown>,
  user: User | null,
  sessionToken?: string,
): Promise<CommandResult> {
  if (command === "login") {
    const e = email.parse(data.email);
    await rateLimit(`login:${e}`, 12);
    const u = await db.user.findUnique({ where: { email: e } });
    if (
      !u ||
      !(await checkPassword(
        z.string().max(128).parse(data.password),
        u.passwordHash,
      ))
    )
      throw new Error("邮箱或密码不正确");
    if (!u.verifiedAt)
      throw new Error("请先通过邮件验证邮箱，可在“重新发送验证邮件”中重发");
    return { session: await newSession(u.id), redirect: "/" };
  }
  if (command === "register") {
    const e = email.parse(data.email);
    await rateLimit(`register:${e}`, 5, 3600);
    const username = z
      .string()
      .min(2)
      .max(24)
      .regex(/^[\p{L}\p{N}_-]+$/u, "用户名只能包含文字、数字、下划线和连字符")
      .parse(data.username);
    const encoded = await passwordHash(password.parse(data.password));
    const invitation = id.parse(data.invitation);
    await db.$transaction(async (tx) => {
      const invite = await tx.invitation.findUnique({
        where: { hash: hash(invitation) },
      });
      if (!invite) throw new Error("邀请码无效或已用完");
      const consumed = await tx.invitation.updateMany({
        where: {
          id: invite.id,
          expiresAt: { gt: new Date() },
          usedCount: { lt: invite.maxUses },
        },
        data: { usedCount: { increment: 1 } },
      });
      if (!consumed.count) throw new Error("邀请码无效或已用完");
      if (
        await tx.user.findFirst({ where: { OR: [{ email: e }, { username }] } })
      )
        throw new Error("邮箱或用户名已被使用");
      const u = await tx.user.create({
        data: { email: e, username, passwordHash: encoded },
      });
      await queueAuthMail(tx, u, "verify");
    });
    return { message: "注册成功，验证邮件已加入发送队列。验证后即可登录。" };
  }
  if (command === "request-reset" || command === "request-verify") {
    const e = email.parse(data.email);
    await rateLimit(`mail:${e}`, 3, 3600);
    const u = await db.user.findUnique({ where: { email: e } });
    if (u && (command === "request-reset" || !u.verifiedAt))
      await db.$transaction((tx) =>
        queueAuthMail(tx, u, command === "request-reset" ? "reset" : "verify"),
      );
    return { message: "如果该邮箱符合条件，邮件将发送到你的收件箱。" };
  }
  if (command === "verify" || command === "reset") {
    const token = id.parse(data.token);
    const newPassword =
      command === "reset"
        ? await passwordHash(password.parse(data.password))
        : null;
    await db.$transaction(async (tx) => {
      const t = await tx.authToken.findUnique({ where: { hash: hash(token) } });
      if (!t || t.purpose !== command || t.expiresAt < new Date())
        throw new Error("链接无效或已过期");
      const consumed = await tx.authToken.deleteMany({
        where: { hash: t.hash },
      });
      if (!consumed.count) throw new Error("链接已使用");
      await tx.user.update({
        where: { id: t.userId },
        data:
          command === "verify"
            ? { verifiedAt: new Date() }
            : { passwordHash: newPassword! },
      });
      if (command === "reset") {
        await tx.session.deleteMany({ where: { userId: t.userId } });
        await tx.authToken.deleteMany({
          where: { userId: t.userId, purpose: "reset" },
        });
      }
    });
    return {
      message:
        command === "verify"
          ? "邮箱已验证，请登录。"
          : "密码已更新，请重新登录。",
    };
  }
  if (!user) throw new Error("请先登录");
  if (command === "logout") {
    if (sessionToken)
      await db.session.deleteMany({ where: { hash: hash(sessionToken) } });
    return { logout: true, redirect: "/account" };
  }
  await rateLimit(`write:${user.id}`, 180, 60);
  if (command.startsWith("novel.") || command.startsWith("admin.novel.")) return executeNovel(command, data, user);
  if (command.startsWith("admin.")) {
    if (user.role !== "ADMIN") throw new Error("需要管理员权限");
    if (command === "admin.invite") {
      const code = secret().slice(0, 24);
      await db.invitation.create({
        data: {
          hash: hash(code),
          maxUses: z.coerce.number().int().min(1).max(100).parse(data.maxUses),
          expiresAt: new Date(Date.now() + 7 * 86400_000),
        },
      });
      return {
        invitation: code,
        message: "邀请码已生成，7 天内有效。请现在复制，之后不再显示。",
      };
    }
    if (command === "admin.approve") {
      await approveCandidate(
        id.parse(data.id),
        z.coerce.number().int().min(1).max(99).parse(data.number),
      );
      return { message: "已关联季度，符合条件的订阅者将收到通知" };
    }
    if (command === "admin.reject") {
      await db.seasonCandidate.updateMany({
        where: { id: id.parse(data.id), status: "PENDING" },
        data: { status: "REJECTED" },
      });
      return { message: "已拒绝，该候选不再重复提交" };
    }
    if (command === "admin.check") {
      await discoverSeries(id.parse(data.seriesId));
      return { message: "检查完成" };
    }
    if (command === "admin.move") {
      const seasonId = id.parse(data.seasonId),
        seriesId = id.parse(data.seriesId),
        number = z.coerce.number().int().min(1).max(99).parse(data.number);
      await db.$transaction(async (tx) => {
        const old = await tx.season.findUniqueOrThrow({
          where: { id: seasonId },
        });
        for (const sid of [...new Set([old.seriesId, seriesId])].sort())
          await lockSeries(tx, sid);
        const target = await tx.series.findUniqueOrThrow({
          where: { id: seriesId },
        });
        if (target.mergedIntoId)
          throw new Error("目标系列已合并，请刷新后重试");
        const conflict = await tx.season.findFirst({
          where: { seriesId, number, id: { not: seasonId } },
        });
        if (conflict) throw new Error("目标系列已有该季度编号，请先纠正编号");
        await tx.season.update({
          where: { id: seasonId },
          data: { seriesId, number, explicitNumber: true },
        });
        await transferEmptySeries(tx, old.seriesId, seriesId);
        await tx.seasonCandidate.updateMany({
          where: { seriesId: old.seriesId, sourceId: old.sourceId },
          data: { status: "REJECTED", reason: "管理员已纠正关联" },
        });
      });
      return {
        message: "关联已纠正，个人进度和评价已保留；纠错操作不补发通知",
      };
    }
    if (command === "admin.retry-mail") {
      const job = await db.mailJob.findUniqueOrThrow({
        where: { id: id.parse(data.id) },
      });
      if (job.sentAt) throw new Error("该邮件已发送");
      await db.mailJob.update({
        where: { id: job.id },
        data: {
          attempts: 0,
          failedAt: null,
          availableAt: new Date(),
          lastError: null,
        },
      });
      return { message: "已重新加入发送队列" };
    }
    throw new Error("未知管理操作");
  }
  if (command === "import" || command === "share") {
    await rateLimit(`source:${user.id}`, 20, 3600);
    const sourceId =
      command === "share"
        ? await resolveShare(z.string().min(1).max(4000).parse(data.text))
        : id.parse(data.sourceId);
    const season = await importSeason(
      sourceId,
      typeof data.query === "string" ? data.query.slice(0, 120) : undefined,
    );
    return { redirect: `/subject/${season.id}` };
  }
  if (command === "collection") {
    const seasonId = id.parse(data.seasonId);
    const rating =
      data.rating === "" || data.rating === null || data.rating === undefined
        ? null
        : z.coerce.number().int().min(1).max(10).parse(data.rating);
    const values = {
      status: z
        .enum(["WISH", "DOING", "DONE", "ON_HOLD", "DROPPED"])
        .parse(data.status),
      private: flag(data.private),
      rating,
      comment: z
        .string()
        .max(2000)
        .parse(data.comment || ""),
    };
    await db.collection.upsert({
      where: { userId_seasonId: { userId: user.id, seasonId } },
      create: { userId: user.id, seasonId, ...values },
      update: values,
    });
    return { message: "收藏已保存" };
  }
  if (command === "collection.remove") {
    const seasonId = id.parse(data.seasonId);
    await db.$transaction(async (tx) => {
      await tx.progress.deleteMany({
        where: { userId: user.id, episode: { seasonId } },
      });
      await tx.review.deleteMany({ where: { userId: user.id, seasonId } });
      await tx.collection.deleteMany({ where: { userId: user.id, seasonId } });
    });
    return { message: "已移除收藏及该季的个人进度和评价" };
  }
  if (command === "progress" || command === "episode.comment") {
    const episode = await db.episode.findUniqueOrThrow({
      where: { id: id.parse(data.episodeId) },
    });
    await db.$transaction(async (tx) => {
      await tx.collection.upsert({
        where: {
          userId_seasonId: { userId: user.id, seasonId: episode.seasonId },
        },
        create: { userId: user.id, seasonId: episode.seasonId },
        update: {},
      });
      const values =
        command === "progress"
          ? { watched: flag(data.watched) }
          : {
              comment: z
                .string()
                .max(2000)
                .parse(data.comment || ""),
            };
      await tx.progress.upsert({
        where: { userId_episodeId: { userId: user.id, episodeId: episode.id } },
        create: { userId: user.id, episodeId: episode.id, ...values },
        update: values,
      });
    });
    return { message: command === "progress" ? "进度已更新" : "吐槽已保存" };
  }
  if (command === "progress.until") {
    const episode = await db.episode.findUniqueOrThrow({
      where: { id: id.parse(data.episodeId) },
    });
    await db.$transaction(async (tx) => {
      await tx.collection.upsert({
        where: {
          userId_seasonId: { userId: user.id, seasonId: episode.seasonId },
        },
        create: { userId: user.id, seasonId: episode.seasonId },
        update: {},
      });
      const episodes = await tx.episode.findMany({
        where: { seasonId: episode.seasonId, number: { lte: episode.number } },
      });
      for (const e of episodes)
        await tx.progress.upsert({
          where: { userId_episodeId: { userId: user.id, episodeId: e.id } },
          create: { userId: user.id, episodeId: e.id, watched: true },
          update: { watched: true },
        });
    });
    return { message: `已标记看到第 ${episode.number} 集` };
  }
  if (command === "review" || command === "review.remove") {
    const seasonId = id.parse(data.seasonId);
    if (command === "review.remove") {
      await db.review.deleteMany({ where: { userId: user.id, seasonId } });
      return { redirect: `/subject/${seasonId}/reviews` };
    }
    const title = z.string().min(1).max(120).parse(data.title),
      body = z.string().min(1).max(30000).parse(data.body);
    const review = await db.$transaction(async (tx) => {
      await tx.collection.upsert({
        where: { userId_seasonId: { userId: user.id, seasonId } },
        create: { userId: user.id, seasonId },
        update: {},
      });
      return tx.review.upsert({
        where: { userId_seasonId: { userId: user.id, seasonId } },
        create: { userId: user.id, seasonId, title, body },
        update: { title, body },
      });
    });
    return { redirect: `/review/${review.id}` };
  }
  if (command === "subscribe") {
    const seriesId = id.parse(data.seriesId);
    if (flag(data.enabled)) await subscribe(user.id, seriesId);
    else
      await db.subscription.deleteMany({
        where: { userId: user.id, seriesId },
      });
    return {
      message: flag(data.enabled)
        ? "已建立季度基线并订阅，新发现的季度将通知你"
        : "已取消订阅",
    };
  }
  if (command === "notification.read") {
    await db.notification.updateMany({
      where: { userId: user.id, ...(data.id ? { id: id.parse(data.id) } : {}) },
      data: { readAt: new Date() },
    });
    return { message: "已标记已读" };
  }
  if (command === "settings") {
    await db.user.update({
      where: { id: user.id },
      data: { emailNotifications: flag(data.emailNotifications) },
    });
    return { message: "设置已保存" };
  }
  throw new Error("未知操作");
}
export function publicError(e: unknown) {
  if (e instanceof z.ZodError)
    return e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("；");
  if (e instanceof Error && !("code" in e)) return e.message;
  return "操作未能完成，请刷新后重试";
}
