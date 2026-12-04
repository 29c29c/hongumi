import { scanQuarterRepairs, applyQuarterRepair, ignoreQuarterRepair, undoQuarterRepair } from "./quarter-repair";
import { setQuarterPaused } from "./quarter-control";
import { normalize } from "./rules";
import { autoSubscribeCollection, saveAutoSubscribe } from "./auto-subscribe";
import { setCollectionStatus } from "./collection-status";
import { batchItems, attachSeasons } from "./admin-bulk";
import { requestNovel } from "./novels";
import { recordActivity } from "./timeline";
import { deleteCatalog } from "./catalog-management";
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
  refreshSeriesName,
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
  if (command === "profile.bio") {
    await db.user.update({
      where: { id: user.id },
      data: {
        bio: z
          .string()
          .max(5000)
          .parse(data.bio || ""),
      },
    });
    return { message: "个人说明已保存" };
  }
  if (command === "password.change") {
    await rateLimit(`password-change:${user.id}`, 5, 900);
    const next = password.parse(data.newPassword);
    if (next !== data.confirmPassword)
      throw new Error("两次输入的新密码不一致");
    const fresh = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    if (
      !(await checkPassword(
        z.string().max(128).parse(data.currentPassword),
        fresh.passwordHash,
      ))
    )
      throw new Error("当前密码不正确");
    if (await checkPassword(next, fresh.passwordHash))
      throw new Error("新密码不能与当前密码相同");
    const encoded = await passwordHash(next);
    await db.$transaction(async (tx) => {
      const changed = await tx.user.updateMany({
        where: { id: user.id, passwordHash: fresh.passwordHash },
        data: { passwordHash: encoded },
      });
      if (!changed.count) throw new Error("账户密码已变更，请重新登录后重试");
      await tx.session.deleteMany({ where: { userId: user.id } });
      await tx.authToken.deleteMany({
        where: { userId: user.id, purpose: "reset" },
      });
    });
    return { logout: true, redirect: "/account?password=changed" };
  }
  if (command === "timeline.post") {
    const body = z
      .string()
      .trim()
      .min(1, "请输入吐槽内容")
      .max(2000)
      .parse(data.body);
    await rateLimit(`timeline:${user.id}`, 20, 3600);
    await db.timelineEvent.create({
      data: {
        userId: user.id,
        kind: "POST",
        label: "发布了一条吐槽",
        body,
        private: flag(data.private),
      },
    });
    return { message: "吐槽已发布" };
  }
  if (command === "timeline.remove") {
    await db.timelineEvent.deleteMany({
      where: { id: id.parse(data.id), userId: user.id },
    });
    return { message: "动态已删除" };
  }

  if (command === "collection.status" || command === "novel.collection.status")
    return setCollectionStatus(
      command.startsWith("novel.") ? "novel" : "season",
      id.parse(data[command.startsWith("novel.") ? "novelId" : "seasonId"]),
      data.status,
      user.id,
    );
  if (command.startsWith("novel.") || command.startsWith("admin.novel."))
    return executeNovel(command, data, user);
  if (command.startsWith("admin.")) {
    if (user.role !== "ADMIN") throw new Error("需要管理员权限");
    if (command === "admin.quarter.scan") return scanQuarterRepairs();
    if (command === "admin.quarter.control") return setQuarterPaused(z.enum(["true", "false"]).parse(String(data.paused)) === "true");
    if (command === "admin.quarter.ignore") return ignoreQuarterRepair(id.parse(data.id));
    if (command === "admin.quarter.undo") return undoQuarterRepair(user.id, id.parse(data.id));
    if (command === "admin.quarter.apply") {
      const items = z.array(z.object({ id, number: z.coerce.number().int().min(1).max(99) })).min(1).max(99).parse(typeof data.items === "string" ? JSON.parse(data.items) : data.items);
      return applyQuarterRepair(user.id, id.parse(data.id), id.parse(data.targetId), items);
    }
    if (command === "admin.quarter.bulk") {
      const ids = z.array(id).min(1).max(50).parse(typeof data.ids === "string" ? JSON.parse(data.ids) : data.ids);
      let count = 0; const failures: string[] = [];
      const { proposedNumber } = await import("./quarter-repair-rules");
      for (const repairId of [...new Set(ids)]) {
        try {
          const repair = await db.quarterRepair.findUniqueOrThrow({ where: { id: repairId } });
          if (repair.level !== "HIGH") throw new Error("仅高可信建议支持批量应用");
          const evidence = repair.evidence as unknown as import("./quarter-repair-rules").RepairEvidence;
          await applyQuarterRepair(user.id, repair.id, repair.targetId, evidence.series.flatMap(s => s.seasons).map(s => ({ id: s.id, number: proposedNumber(s) })));
          count++;
        } catch (e) { failures.push(`${repairId}：${publicError(e)}`); }
      }
      return { message: `已关联 ${count} 组；失败 ${failures.length} 组。${failures.join("；")}` };
    }
    if (command === "admin.candidates.bulk") {
      const items = batchItems.parse(data.items);
      const decision = z.enum(["reject", "approve"]).parse(data.decision);
      const ids = [...new Set(items.map((i) => i.id))];
      if (decision === "reject") {
        const result = await db.seasonCandidate.updateMany({
          where: { id: { in: ids }, status: "PENDING" },
          data: { status: "REJECTED" },
        });
        return {
          message: `已拒绝 ${result.count} 项；${ids.length - result.count} 项已处理或不存在。拒绝后不再重复提交。`,
        };
      }
      let count = 0;
      const failures: string[] = [];
      for (const candidateId of ids) {
        try {
          await approveCandidate(
            candidateId,
            items.find((i) => i.id === candidateId)!.number,
          );
          count++;
        } catch (e) {
          failures.push(`${candidateId}：${publicError(e)}`);
        }
      }
      return {
        message: `已通过 ${count} 项，失败 ${failures.length} 项。${failures.join("；")}`,
      };
    }
    if (command === "admin.series.attach")
      return attachSeasons(
        id.parse(data.seriesId),
        batchItems.parse(data.items),
      );
    if (command === "admin.catalog.delete")
      return deleteCatalog(
        z.enum(["season", "series", "novel"]).parse(data.kind),
        id.parse(data.id),
        z.string().max(300).parse(data.confirmation),
      );
    if (command === "admin.catalog.restore") {
      await rateLimit(`catalog-restore:${user.id}`, 20, 3600);
      const block = await db.catalogBlock.findUniqueOrThrow({
        where: { id: id.parse(data.id) },
      });
      if (block.kind === "novel") {
        const novel = await requestNovel(block.sourceId, block.id);
        return {
          redirect: `/novel/${novel.id}`,
          message: "已恢复收录，小说资料和改编关系将在后台同步",
        };
      }
      if (block.kind !== "season") throw new Error("不支持恢复此类条目");
      const season = await importSeason(block.sourceId, undefined, {
        restoreBlockId: block.id,
        fast: true,
      });
      return {
        redirect: `/subject/${season.id}`,
        message: "已恢复收录，关联季度将在后台检查；已删除的个人记录不会恢复",
      };
    }
    if (command === "admin.catalog.unblock") {
      await db.catalogBlock.deleteMany({ where: { id: id.parse(data.id) } });
      return { message: "已解除自动收录屏蔽，可重新导入条目" };
    }
    if (command === "admin.catalog.edit") {
      const kind = z.enum(["season", "novel", "series"]).parse(data.kind),
        target = id.parse(data.id);
      const title = z.string().trim().min(1).max(200).parse(data.title);
      if (kind === "series")
        await db.series.update({ where: { id: target }, data: { title } });
      else if (kind === "season")
        await db.season.update({
          where: { id: target },
          data: {
            title,
            summary: z
              .string()
              .max(10000)
              .parse(data.summary || ""),
          },
        });
      else
        await db.novel.update({
          where: { id: target },
          data: {
            title,
            summary: z
              .string()
              .max(10000)
              .parse(data.summary || ""),
          },
        });
      return { message: "条目信息已保存，上游重新同步可能更新这些字段" };
    }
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
        await refreshSeriesName(tx, seriesId);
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
    const deleted = await db.catalogBlock.findUnique({
      where: { kind_sourceId: { kind: "season", sourceId } },
    });
    if (deleted && user.role === "ADMIN")
      return execute("admin.catalog.restore", { id: deleted.id }, user);
    const season = await importSeason(
      sourceId,
      typeof data.query === "string" ? data.query.slice(0, 120) : undefined,
      { fast: true },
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
    await db.$transaction(async (tx) => {
      await autoSubscribeCollection(tx, user.id, seasonId);
      const old = await tx.collection.findUnique({
        where: { userId_seasonId: { userId: user.id, seasonId } },
      });
      await tx.collection.upsert({
        where: { userId_seasonId: { userId: user.id, seasonId } },
        create: { userId: user.id, seasonId, ...values },
        update: values,
      });
      if (
        !old ||
        old.status !== values.status ||
        old.rating !== values.rating ||
        old.comment !== values.comment
      ) {
        await recordActivity(tx, {
          userId: user.id,
          seasonId,
          kind: "COLLECTION",
          label: {
            WISH: "想看",
            DOING: "在看",
            DONE: "看过",
            ON_HOLD: "搁置了",
            DROPPED: "抛弃了",
          }[values.status],
          body: values.comment,
          rating: values.rating,
        });
      }
      if (old?.comment && !values.comment)
        await tx.timelineEvent.updateMany({
          where: { userId: user.id, seasonId, kind: "COLLECTION" },
          data: { body: "" },
        });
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
      await autoSubscribeCollection(tx, user.id, episode.seasonId);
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
      const old = await tx.progress.findUnique({
        where: { userId_episodeId: { userId: user.id, episodeId: episode.id } },
      });
      await tx.progress.upsert({
        where: { userId_episodeId: { userId: user.id, episodeId: episode.id } },
        create: { userId: user.id, episodeId: episode.id, ...values },
        update: values,
      });
      if (
        command === "progress" &&
        (old?.watched ?? false) !== flag(data.watched)
      )
        await recordActivity(tx, {
          userId: user.id,
          seasonId: episode.seasonId,
          episodeId: episode.id,
          kind: "PROGRESS",
          label: `${flag(data.watched) ? "看过" : "撤销看过"}第 ${episode.number} 集`,
        });
      if (command === "episode.comment" && old?.comment !== data.comment) {
        if (data.comment)
          await recordActivity(tx, {
            userId: user.id,
            seasonId: episode.seasonId,
            episodeId: episode.id,
            kind: "COMMENT",
            label: `吐槽了第 ${episode.number} 集`,
            body: String(data.comment),
          });
        else
          await tx.timelineEvent.deleteMany({
            where: { userId: user.id, episodeId: episode.id, kind: "COMMENT" },
          });
      }
    });
    return { message: command === "progress" ? "进度已更新" : "吐槽已保存" };
  }
  if (command === "progress.until") {
    const episode = await db.episode.findUniqueOrThrow({
      where: { id: id.parse(data.episodeId) },
    });
    await db.$transaction(async (tx) => {
      await autoSubscribeCollection(tx, user.id, episode.seasonId);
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
      const before = await tx.progress.count({
        where: {
          userId: user.id,
          watched: true,
          episodeId: { in: episodes.map((e) => e.id) },
        },
      });
      for (const e of episodes)
        await tx.progress.upsert({
          where: { userId_episodeId: { userId: user.id, episodeId: e.id } },
          create: { userId: user.id, episodeId: e.id, watched: true },
          update: { watched: true },
        });
      if (before < episodes.length)
        await recordActivity(tx, {
          userId: user.id,
          seasonId: episode.seasonId,
          episodeId: episode.id,
          kind: "PROGRESS",
          label: `看到了第 ${episode.number} 集`,
        });
    });
    return { message: `已标记看到第 ${episode.number} 集` };
  }
  if (command === "review" || command === "review.remove") {
    const seasonId = id.parse(data.seasonId);
    if (command === "review.remove") {
      await db.$transaction([
        db.review.deleteMany({ where: { userId: user.id, seasonId } }),
        db.timelineEvent.deleteMany({
          where: { userId: user.id, seasonId, kind: "REVIEW" },
        }),
      ]);
      return { redirect: `/subject/${seasonId}/reviews` };
    }
    const title = z.string().min(1).max(120).parse(data.title),
      body = z.string().min(1).max(30000).parse(data.body);
    const review = await db.$transaction(async (tx) => {
      await autoSubscribeCollection(tx, user.id, seasonId);
      await tx.collection.upsert({
        where: { userId_seasonId: { userId: user.id, seasonId } },
        create: { userId: user.id, seasonId },
        update: {},
      });
      const saved = await tx.review.upsert({
        where: { userId_seasonId: { userId: user.id, seasonId } },
        create: { userId: user.id, seasonId, title, body },
        update: { title, body },
      });
      await recordActivity(tx, {
        userId: user.id,
        seasonId,
        kind: "REVIEW",
        label: "发表了长评",
        body: title,
      });
      return saved;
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
  if (command === "settings.evaluation-privacy") {
    const enabled = flag(data.privateEvaluations);
    await db.user.update({
      where: { id: user.id },
      data: { privateEvaluations: enabled },
    });
    return {
      message: enabled
        ? "所有评价已设为仅自己可见，原有公开／私密设置已保留"
        : "已恢复每条收藏原本的公开／私密设置",
    };
  }
  if (command === "settings.auto-subscribe")
    return saveAutoSubscribe(user.id, flag(data.autoSubscribeSeries));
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
