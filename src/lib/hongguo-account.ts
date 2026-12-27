import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { HongguoJob } from "@prisma/client";
import { db, type Tx } from "./db";
import { coverKey, coverUrl } from "./cover-archive";
import { detailSource, SourceReadError } from "./upstream";
import { importFailure } from "./hongguo-import-errors";
import { saveDetail, queueSeasonSync } from "./catalog";
import { enqueueCatalog } from "./novels";
import {
  categories,
  AccountError,
  AccountProfileError,
  decryptAccount,
  encryptAccount,
  featureEnabled,
  safeAccountError,
  type Category,
  type LibraryItem,
} from "./hongguo-account-rules";
import {
  createOfficialQr,
  pollOfficialQr,
  verifyOfficialAccount,
  readAccountPage,
  pacedAccount,
  type Credentials,
  type QrContext,
} from "./hongguo-account-source";
const active = ["PENDING", "RUNNING"];
export function requireHongguo() {
  if (!featureEnabled())
    throw new AccountError("FORMAT", "红果账号功能尚未启用");
}
async function lockUser(tx: Tx, userId: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`hg-user:${userId}`}))::text`;
}
export async function startQr(userId: string) {
  requireHongguo();
  encryptAccount({}, userId); // fail before creating an operation when key is missing
  return db.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const recent = await tx.hongguoQr.count({
      where: { userId, createdAt: { gt: new Date(Date.now() - 60000) } },
    });
    if (recent >= 3)
      throw new AccountError("RATE", "二维码申请过于频繁，请稍后重试");
    await tx.hongguoQr.updateMany({
      where: {
        userId,
        status: { in: ["CREATING", "WAITING", "SCANNED", "VERIFYING"] },
      },
      data: {
        status: "CANCELLED",
        context: "",
        image: "",
        lease: null,
        lockedUntil: null,
      },
    });
    const q = await tx.hongguoQr.create({
      data: { userId, expiresAt: new Date(Date.now() + 300000) },
    });
    return { operationId: q.id };
  });
}
export async function cancelQr(userId: string, id: string) {
  await db.$transaction(async (tx) => {
    await lockUser(tx, userId);
    await tx.hongguoQr.updateMany({
      where: {
        id,
        userId,
        status: { in: ["CREATING", "WAITING", "SCANNED", "VERIFYING"] },
      },
      data: {
        status: "CANCELLED",
        context: "",
        image: "",
        lease: null,
        lockedUntil: null,
      },
    });
  });
  return { message: "已取消扫码" };
}
export async function unbindHongguo(userId: string) {
  await db.$transaction(async (tx) => {
    await lockUser(tx, userId);
    await tx.hongguoQr.deleteMany({ where: { userId } });
    await tx.hongguoBinding.deleteMany({ where: { userId } });
  });
  return { message: "已解绑，旧授权及同步片单已清除，本站条目与个人收藏保留" };
}
async function enqueueSync(tx: Tx, bindingId: string) {
  await tx.hongguoJob.createMany({
    data: categories.map((category) => ({ bindingId, kind: "SYNC", category })),
  });
}
export async function requestHongguoSync(userId: string) {
  requireHongguo();
  return db.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const binding = await tx.hongguoBinding.findUnique({ where: { userId } });
    if (!binding) throw new AccountError("AUTH", "请先绑定红果账号");
    const running = await tx.hongguoJob.findMany({
      where: { bindingId: binding.id, kind: "SYNC", status: { in: active } },
      select: { id: true },
    });
    if (running.length)
      return { jobIds: running.map((j) => j.id), message: "同步任务正在执行" };
    if (binding.status !== "ACTIVE")
      throw new AccountError("AUTH", "红果授权已暂停，请重新扫码授权");
    if (binding.lastRequestedAt.getTime() + 300000 > Date.now())
      throw new AccountError("RATE", "两次手动同步至少间隔 5 分钟");
    await tx.hongguoBinding.update({
      where: { id: binding.id },
      data: { lastRequestedAt: new Date() },
    });
    await enqueueSync(tx, binding.id);
    return { message: "已提交同步任务" };
  });
}
// Import results outlive category snapshots and are removed with the binding.
// Include older batches too, even when they no longer appear in recent jobs.
function unavailableSources(bindingId: string) {
  return Prisma.sql`
    SELECT DISTINCT i."sourceId"
    FROM "HongguoImportItem" i JOIN "HongguoJob" j ON j.id=i."jobId"
    WHERE j."bindingId"=${bindingId} AND j.kind='IMPORT' AND i.status='UNAVAILABLE'
    AND NOT EXISTS (SELECT 1 FROM "Season" s WHERE s."sourceId"=i."sourceId")`;
}
async function unavailableIds(tx: Tx, bindingId: string) {
  const rows = await tx.$queryRaw<{ sourceId: string }[]>(unavailableSources(bindingId));
  return new Set(rows.map((r) => r.sourceId));
}
export async function requestHongguoImport(
  userId: string,
  memberIds: string[],
) {
  requireHongguo();
  const unique = [...new Set(memberIds)];
  if (!unique.length || unique.length > 50)
    throw new AccountError("FORMAT", "每批请选择 1–50 部短剧");
  return db.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const binding = await tx.hongguoBinding.findUnique({ where: { userId } });
    if (!binding) throw new AccountError("AUTH", "请先绑定红果账号");
    const members = await tx.hongguoMember.findMany({
      where: { bindingId: binding.id, id: { in: unique } },
    });
    if (members.length !== unique.length)
      throw new AccountError(
        "FORMAT",
        "片单记录已变化或无权访问，请刷新后重选",
      );
    if (members.some((m) => !m.online || !/^[1-9]\d{7,29}$/.test(m.sourceId)))
      throw new AccountError("FORMAT", "待上线作品暂不能收录");
    const unavailable = await unavailableIds(tx, binding.id);
    const sourceIds = [...new Set(members.map((m) => m.sourceId))]
      .filter((id) => !unavailable.has(id));
    if (!sourceIds.length)
      throw new AccountError("FORMAT", "所选作品均已下架，无需重复收录");
    if (
      await tx.catalogBlock.count({
        where: { kind: "season", sourceId: { in: sourceIds } },
      })
    )
      throw new AccountError(
        "FORMAT",
        "选择中包含管理员屏蔽作品，请取消勾选后重试",
      );
    const existing = await tx.hongguoJob.findFirst({
      where: { bindingId: binding.id, kind: "IMPORT", status: { in: active } },
    });
    if (existing)
      return {
        jobId: existing.id,
        message: "已有批量收录任务，请等待完成后再提交",
      };
    const quotaKey = `hg-import:${userId}:${Math.floor(Date.now() / 3600000)}`;
    const quota = await tx.rateLimit.upsert({
      where: { key: quotaKey },
      create: {
        key: quotaKey,
        count: sourceIds.length,
        expiresAt: new Date(Date.now() + 3600000),
      },
      update: { count: { increment: sourceIds.length } },
    });
    if (quota.count > 200)
      throw new AccountError("RATE", "批量收录每小时最多 200 部，请稍后重试");
    const job = await tx.hongguoJob.create({
      data: {
        bindingId: binding.id,
        kind: "IMPORT",
        items: {
          create: sourceIds.map((sourceId) => ({
            sourceId,
            title: members.find((m) => m.sourceId === sourceId)!.title,
          })),
        },
      },
    });
    return { jobId: job.id, message: "已加入后台收录队列" };
  });
}
export async function retryHongguoImport(userId: string, jobId: string) {
  const job = await db.hongguoJob.findFirst({
    where: { id: jobId, kind: "IMPORT", binding: { userId } },
    include: { items: { where: { status: { in: ["FAILED", "PENDING"] } } } },
  });
  if (!job || active.includes(job.status))
    throw new AccountError("FORMAT", "没有可重试的失败任务");
  const rows = await db.hongguoMember.findMany({
    where: {
      bindingId: job.bindingId,
      sourceId: { in: job.items.map((i) => i.sourceId) },
    },
  });
  const seen = new Set<string>();
  if (!rows.length)
    throw new AccountError("FORMAT", "没有可重试的失败项目");
  return requestHongguoImport(
    userId,
    rows
      .filter((r) => !seen.has(r.sourceId) && !!seen.add(r.sourceId))
      .map((r) => r.id),
  );
}
export async function hongguoAccountState(userId: string) {
  const b = await db.hongguoBinding.findUnique({
    where: { userId },
    select: { id: true, name: true, status: true, lastRequestedAt: true },
  });
  if (!b) return { enabled: featureEnabled(), binding: null, jobs: [] };
  const jobs = await db.hongguoJob.findMany({
    where: { bindingId: b.id },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      kind: true,
      category: true,
      status: true,
      pages: true,
      unresolved: true,
      error: true,
      createdAt: true,
      updatedAt: true,
      items: {
        select: {
          id: true,
          sourceId: true,
          title: true,
          status: true,
          seasonId: true,
          error: true,
        },
      },
    },
  });
  const sync = await Promise.all(
    categories.map(async (category) => {
      const latest = await db.hongguoJob.findFirst({
        where: { bindingId: b.id, kind: "SYNC", category },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          status: true,
          error: true,
          unresolved: true,
          pages: true,
        },
      });
      const lastSuccess = await db.hongguoJob.findFirst({
        where: { bindingId: b.id, kind: "SYNC", category, status: "DONE" },
        orderBy: { updatedAt: "desc" },
        select: { updatedAt: true },
      });
      return {
        category,
        ...latest,
        lastSuccessAt: lastSuccess?.updatedAt || null,
      };
    }),
  );
  return { enabled: featureEnabled(), binding: b, jobs, sync };
}
export async function hongguoLibrary(
  userId: string,
  input: {
    catalogued?: string;
    category?: string;
    collected?: string;
    order?: string;
    q?: string;
    page?: string;
  },
) {
  const b = await db.hongguoBinding.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (!b)
    return { rows: [], total: 0, page: 1, pages: 1, sourceOrderReady: true };
  const cat = categories.includes(input.category as Category)
      ? input.category
      : "all",
    q = (input.q || "").trim().slice(0, 120),
    unavailable = input.catalogued === "unavailable",
    catalogued = !unavailable && input.catalogued !== "no";
  const collected =
    catalogued && ["yes", "no"].includes(input.collected || "")
      ? input.collected
      : "all";
  const ownCollection = Prisma.sql`EXISTS (SELECT 1 FROM "Collection" c WHERE c."seasonId"=s.id AND c."userId"=${userId})`;
  const collectionFilter =
    collected === "yes"
      ? Prisma.sql`AND ${ownCollection}`
      : collected === "no"
        ? Prisma.sql`AND NOT ${ownCollection}`
        : Prisma.empty;
  const state = catalogued
    ? Prisma.sql`s.id IS NOT NULL`
    : Prisma.sql`s.id IS NULL AND m."sourceId" ${unavailable ? Prisma.sql`IN` : Prisma.sql`NOT IN`} (${unavailableSources(b.id)})`;
  const condition = Prisma.sql`m."bindingId"=${b.id} ${cat !== "all" ? Prisma.sql`AND m.category=${cat}` : Prisma.empty} ${q ? Prisma.sql`AND strpos(lower(COALESCE(s.title,m.title)),lower(${q}))>0` : Prisma.empty} AND ${state} ${collectionFilter}`;
  const [count] = await db.$queryRaw<
    { total: number; unordered: number }[]
  >`SELECT COUNT(DISTINCT m."sourceId")::int AS total, COUNT(*) FILTER (WHERE m."sourcePosition" IS NULL)::int AS unordered FROM "HongguoMember" m LEFT JOIN "Season" s ON s."sourceId"=m."sourceId" WHERE ${condition}`;
  const pages = Math.max(1, Math.ceil(count.total / 20)),
    page = Math.min(pages, Math.max(1, Math.floor(Number(input.page) || 1)));
  // Keep the existing catalogue view order. Pending entries use the exact
  // category snapshot order, choosing one occurrence before SQL pagination.
  const categoryOrder = Prisma.sql`CASE m.category WHEN 'favorite' THEN 0 WHEN 'like' THEN 1 ELSE 2 END`;
  const direction = input.order === "desc" ? Prisma.sql`DESC` : Prisma.sql`ASC`;
  const nullOrder =
    input.order === "desc" ? Prisma.sql`NULLS FIRST` : Prisma.sql`NULLS LAST`;
  const ids = catalogued
    ? await db.$queryRaw<
        { sourceId: string }[]
      >`SELECT m."sourceId" FROM "HongguoMember" m LEFT JOIN "Season" s ON s."sourceId"=m."sourceId" WHERE ${condition} GROUP BY m."sourceId" ORDER BY MAX(m."syncedAt") DESC,m."sourceId" LIMIT 20 OFFSET ${(page - 1) * 20}`
    : await db.$queryRaw<{ sourceId: string }[]>`
      WITH ordered AS (
        SELECT DISTINCT ON (m."sourceId") m."sourceId", m."sourcePosition", ${categoryOrder} AS priority
        FROM "HongguoMember" m LEFT JOIN "Season" s ON s."sourceId"=m."sourceId"
        WHERE ${condition}
        ORDER BY m."sourceId", ${categoryOrder}, m."sourcePosition" ASC NULLS LAST
      ) SELECT "sourceId" FROM ordered
      ORDER BY priority ${direction}, "sourcePosition" ${direction} ${nullOrder}, "sourceId" ${direction}
      LIMIT 20 OFFSET ${(page - 1) * 20}`;
  const sourceIds = ids.map((i) => i.sourceId);
  const [members, seasons, blocks] = await Promise.all([
    db.hongguoMember.findMany({
      where: { bindingId: b.id, sourceId: { in: sourceIds } },
      orderBy: [{ online: "desc" }, { category: "asc" }],
    }),
    db.season.findMany({
      where: { sourceId: { in: sourceIds } },
      select: {
        id: true,
        sourceId: true,
        title: true,
        summary: true,
        cover: true,
        episodeCount: true,
        collections: {
          where: { userId },
          select: { status: true, private: true },
        },
      },
    }),
    db.catalogBlock.findMany({
      where: { kind: "season", sourceId: { in: sourceIds } },
      select: { sourceId: true },
    }),
  ]);
  // Resolve public catalogue assets in one query; private unimported member
  // images must not create public archive rows.
  const archived = new Set(
    (
      await db.coverAsset.findMany({
        where: { id: { in: seasons.map((s) => coverKey(s.cover)) } },
        select: { id: true },
      })
    ).map((a) => a.id),
  );
  return {
    total: count.total,
    sourceOrderReady: count.unordered === 0,
    page,
    pages,
    rows: sourceIds.map((sourceId) => {
      const group = members.filter((m) => m.sourceId === sourceId),
        member = group[0],
        season = seasons.find((s) => s.sourceId === sourceId);
      return {
        id: member.id,
        sourceId,
        title: season?.title || member.title,
        summary: season?.summary || member.summary,
        cover:
          season?.cover && archived.has(coverKey(season.cover))
            ? coverUrl(season.cover)
            : season?.cover || member.cover,
        episodeCount: season?.episodeCount || member.episodeCount,
        online: group.some((m) => m.online),
        unavailable,
        categories: group.map((m) => m.category as Category),
        seasonId: season?.id || null,
        status: season?.collections[0]?.status,
        private: season?.collections[0]?.private || false,
        blocked: blocks.some((b) => b.sourceId === sourceId),
      };
    }),
  };
}
export type AccountAdapter = {
  createQr: typeof createOfficialQr;
  pollQr: typeof pollOfficialQr;
  verify: typeof verifyOfficialAccount;
  page: typeof readAccountPage;
  detail: typeof detailSource;
  pace: typeof pacedAccount;
};

// Old batch imports did not queue season identity/discovery. Backfill only
// missing tasks; completed/failed jobs keep their existing retry history.
export async function scheduleHongguoSeasonSync() {
  if (!featureEnabled()) return;
  const rows = await db.$queryRaw<{ sourceId: string }[]>`
    SELECT DISTINCT s."sourceId" FROM "HongguoImportItem" i
    JOIN "HongguoJob" b ON b.id=i."jobId" AND b.kind='IMPORT'
    JOIN "Season" s ON s.id=i."seasonId" AND s."sourceId"=i."sourceId"
    WHERE i.status IN ('DONE','EXISTS')
      AND NOT EXISTS (SELECT 1 FROM "CatalogJob" j WHERE j.key='season-sync:' || s."sourceId" || '::manual')
      AND NOT EXISTS (SELECT 1 FROM "CatalogBlock" c WHERE c.kind='season' AND c."sourceId"=s."sourceId")
    ORDER BY s."sourceId" LIMIT 100`;
  for (const { sourceId } of rows)
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`source:${sourceId}`}))::text`;
      if (
        !(await tx.season.findUnique({
          where: { sourceId },
          select: { id: true },
        })) ||
        (await tx.catalogBlock.findUnique({
          where: { kind_sourceId: { kind: "season", sourceId } },
          select: { id: true },
        }))
      )
        return;
      await enqueueCatalog(tx, "season-sync", sourceId, undefined, "manual");
    });
}
const official: AccountAdapter = {
  createQr: createOfficialQr,
  pollQr: pollOfficialQr,
  verify: verifyOfficialAccount,
  page: readAccountPage,
  detail: detailSource,
  pace: pacedAccount,
};
async function processQr(adapter: AccountAdapter) {
  await db.hongguoQr.updateMany({
    where: {
      status: { in: ["CREATING", "WAITING", "SCANNED", "VERIFYING"] },
      expiresAt: { lte: new Date() },
    },
    data: {
      status: "EXPIRED",
      context: "",
      image: "",
      lease: null,
      lockedUntil: null,
    },
  });
  // Purge abandoned operations and encrypted contexts, including from expired worker leases.
  await db.hongguoQr.deleteMany({
    where: { expiresAt: { lt: new Date(Date.now() - 86400000) } },
  });
  const lease = randomUUID();
  const qr = await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM "HongguoQr" WHERE status IN ('CREATING','WAITING','SCANNED','VERIFYING') AND "expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AND "availableAt"<=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AND ("lockedUntil" IS NULL OR "lockedUntil"<(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')) ORDER BY "availableAt" LIMIT 1 FOR UPDATE SKIP LOCKED`;
    return rows[0]
      ? tx.hongguoQr.update({
          where: { id: rows[0].id },
          data: { lease, lockedUntil: new Date(Date.now() + 300000) },
        })
      : null;
  });
  if (!qr) return;
  const guard = {
    id: qr.id,
    lease,
    status: { in: ["CREATING", "WAITING", "SCANNED", "VERIFYING"] },
    expiresAt: { gt: new Date() },
  };
  try {
    if (qr.status === "CREATING") {
      const r = await adapter.createQr();
      await db.hongguoQr.updateMany({
        where: guard,
        data: {
          status: "WAITING",
          context: encryptAccount(r.context, qr.userId),
          image: r.image,
          expiresAt: r.expiresAt,
          availableAt: new Date(Date.now() + 3000),
          lease: null,
          lockedUntil: null,
          attempts: 0,
          error: null,
        },
      });
      return;
    }
    const r = await adapter.pollQr(
      decryptAccount<QrContext>(qr.context, qr.userId),
    );
    if (r.state !== "confirmed") {
      await db.hongguoQr.updateMany({
        where: guard,
        data: {
          status: r.state === "scanned" ? "SCANNED" : "WAITING",
          context: encryptAccount(r.context, qr.userId),
          availableAt: new Date(Date.now() + 3000),
          lease: null,
          lockedUntil: null,
          attempts: 0,
          error: null,
        },
      });
      return;
    }
    const verified = await adapter.verify(r.context);
    await db.$transaction(async (tx) => {
      await lockUser(tx, qr.userId);
      const current = await tx.hongguoQr.findFirst({
        where: { ...guard, expiresAt: { gt: new Date() } },
      });
      if (!current) return;
      await tx.hongguoBinding.deleteMany({ where: { userId: qr.userId } });
      const binding = await tx.hongguoBinding.create({
        data: {
          userId: qr.userId,
          uid: verified.uid,
          name: verified.name,
          credentials: encryptAccount(verified.credentials, qr.userId),
        },
      });
      await enqueueSync(tx, binding.id);
      await tx.hongguoQr.update({
        where: { id: qr.id },
        data: {
          status: "BOUND",
          context: "",
          image: "",
          lease: null,
          lockedUntil: null,
          error: null,
        },
      });
    });
  } catch (e) {
    if (e instanceof AccountProfileError) {
      // Constructed from fixed field names, types and guest/login booleans only.
      // Never log the response, returned identity, device, token or cookies.
      console.warn(
        "[hongguo-account] profile-check",
        JSON.stringify(e.diagnostic),
      );
    }
    const retry =
      e instanceof AccountError && e.kind === "NETWORK" && qr.attempts < 2;
    await db.hongguoQr.updateMany({
      where: guard,
      data: {
        status: retry
          ? qr.status
          : e instanceof AccountError && e.kind === "EXPIRED"
            ? "EXPIRED"
            : "FAILED",
        error: safeAccountError(e),
        attempts: { increment: 1 },
        availableAt: new Date(Date.now() + (qr.attempts ? 300000 : 60000)),
        ...(!retry ? { context: "", image: "" } : {}),
        lease: null,
        lockedUntil: null,
      },
    });
  }
}
async function claimJob() {
  const lease = randomUUID();
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT j.id FROM "HongguoJob" j JOIN "HongguoBinding" b ON b.id=j."bindingId" WHERE (j.status='PENDING' OR (j.status='RUNNING' AND j."lockedUntil"<(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))) AND j."availableAt"<=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AND (j.kind='IMPORT' OR b.status='ACTIVE') AND NOT EXISTS (SELECT 1 FROM "HongguoJob" running WHERE running."bindingId"=j."bindingId" AND running.id<>j.id AND running.status='RUNNING' AND running."lockedUntil">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')) ORDER BY j."availableAt",j."createdAt" LIMIT 1 FOR UPDATE OF j SKIP LOCKED`;
    return rows[0]
      ? tx.hongguoJob.update({
          where: { id: rows[0].id },
          data: {
            lease,
            status: "RUNNING",
            lockedUntil: new Date(Date.now() + 300000),
          },
        })
      : null;
  });
}
async function syncPage(job: HongguoJob, adapter: AccountAdapter) {
  const binding = await db.hongguoBinding.findUnique({
    where: { id: job.bindingId },
  });
  if (!binding) return;
  const category = job.category as Category;
  if (job.pages >= 100)
    throw new AccountError(
      "FORMAT",
      "已达到本次分页预算，同步未完成，旧快照保留",
    );
  const credentials = decryptAccount<Credentials>(
    binding.credentials,
    binding.userId,
  );
  const page = await adapter.page(
    credentials,
    binding.uid,
    category,
    job.cursor,
    job.phase === 0,
  );
  const map = new Map(
    (job.staged as unknown as LibraryItem[]).map((i) => [i.sourceId, i]),
  );
  page.items.forEach((i) => {
    if (!map.get(i.sourceId)?.online || i.online) map.set(i.sourceId, i);
  });
  if (map.size > 5000)
    throw new AccountError(
      "FORMAT",
      "已达到本次作品预算，同步未完成，旧快照保留",
    );
  const fingerprint = `${job.phase}:${page.items
    .map((i) => i.sourceId)
    .sort()
    .join(",")}`;
  if (page.next && (job.seen.includes(fingerprint) || page.next === job.cursor))
    throw new AccountError("FORMAT", "接口重复返回分页，同步未完成");
  const partial =
      job.partial || page.unresolved > 0 || (!page.next && !page.complete),
    unresolved = job.unresolved + page.unresolved;
  const anotherPhase =
    category === "reservation" && job.phase === 0 && !page.next;
  await db.$transaction(
    async (tx) => {
      await lockUser(tx, binding.userId);
      const current = await tx.hongguoJob.findFirst({
        where: { id: job.id, lease: job.lease, status: "RUNNING" },
      });
      if (
        !current ||
        !(await tx.hongguoBinding.findUnique({ where: { id: binding.id } }))
      )
        return;
      const staged = [...map.values()];
      if (page.next || anotherPhase) {
        await tx.hongguoJob.update({
          where: { id: job.id },
          data: {
            staged: staged as unknown as Prisma.InputJsonValue,
            cursor: page.next || "0",
            phase: anotherPhase ? 1 : job.phase,
            seen: [...job.seen, fingerprint],
            pages: { increment: 1 },
            unresolved,
            partial,
            status: "PENDING",
            lease: null,
            lockedUntil: null,
            availableAt: new Date(Date.now() + 1000),
            attempts: 0,
          },
        });
        return;
      }
      const unavailable = await unavailableIds(tx, binding.id);
      if (!partial)
        await tx.hongguoMember.deleteMany({
          where: {
            bindingId: binding.id,
            category,
            sourceId: { notIn: [...unavailable, ...staged.map((i) => i.sourceId)] },
          },
        });
      for (const [sourcePosition, item] of staged.entries()) {
        if (unavailable.has(item.sourceId)) continue;
        await tx.hongguoMember.upsert({
          where: {
            bindingId_category_sourceId: {
              bindingId: binding.id,
              category,
              sourceId: item.sourceId,
            },
          },
          // Staged arrays preserve first occurrence across pages and restarts.
          // Incomplete reads may merge metadata but must not replace the last
          // complete order or assign conflicting positions to new records.
          create: {
            bindingId: binding.id,
            category,
            ...item,
            sourcePosition: partial ? null : sourcePosition,
          },
          update: {
            ...item,
            syncedAt: new Date(),
            ...(!partial ? { sourcePosition } : {}),
          },
        });
      }
      await tx.hongguoJob.update({
        where: { id: job.id },
        data: {
          status: partial ? "PARTIAL" : "DONE",
          partial,
          staged: [],
          seen: [],
          pages: { increment: 1 },
          unresolved,
          error: partial
            ? "已保存读到的记录；接口分页终点未确认，未删除旧片单"
            : null,
          lease: null,
          lockedUntil: null,
        },
      });
    },
    { timeout: 30000 },
  );
}
// IMPORT jobs use phase for the retry round and seen for the pending IDs
// deferred this round. Finish other items before releasing the job to wait.
const searchRetryDelays = [60_000, 300_000];
async function importItem(job: HongguoJob, adapter: AccountAdapter) {
  const binding = await db.hongguoBinding.findUnique({
    where: { id: job.bindingId },
  });
  if (!binding) return;
  const item = await db.hongguoImportItem.findFirst({
    where: { jobId: job.id, status: "PENDING", sourceId: { notIn: job.seen } },
    orderBy: { id: "asc" },
  });
  if (!item) {
    if (job.seen.length && job.phase < searchRetryDelays.length) {
      await db.hongguoJob.updateMany({
        where: { id: job.id, lease: job.lease, status: "RUNNING" },
        data: {
          status: "PENDING",
          phase: { increment: 1 },
          seen: [],
          availableAt: new Date(Date.now() + searchRetryDelays[job.phase]),
          lease: null,
          lockedUntil: null,
        },
      });
      return;
    }
    const failures = await db.hongguoImportItem.count({
      where: { jobId: job.id, status: { in: ["FAILED", "UNAVAILABLE"] } },
    });
    await db.hongguoJob.updateMany({
      where: { id: job.id, lease: job.lease },
      data: {
        status: failures ? "PARTIAL" : "DONE",
        error: null,
        lease: null,
        lockedUntil: null,
      },
    });
    return;
  }
  let phase: "detail" | "save" = "detail";
  try {
    if (
      await db.catalogBlock.findUnique({
        where: { kind_sourceId: { kind: "season", sourceId: item.sourceId } },
      })
    )
      throw new AccountError("FORMAT", "管理员已屏蔽此作品");
    const existing = await db.season.findUnique({
      where: { sourceId: item.sourceId },
    });
    const detail = existing
      ? null
      : await adapter.pace(`catalog:${binding.uid}`, () =>
          adapter.detail(item.sourceId, { skipIdentity: true }),
        );
    phase = "save";
    await db.$transaction(
      async (tx) => {
        await lockUser(tx, binding.userId);
        if (
          !(await tx.hongguoJob.findFirst({
            where: { id: job.id, lease: job.lease, status: "RUNNING" },
          }))
        )
          return;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`source:${item.sourceId}`}))::text`;
        if (
          await tx.catalogBlock.findUnique({
            where: {
              kind_sourceId: { kind: "season", sourceId: item.sourceId },
            },
          })
        )
          throw new AccountError("FORMAT", "管理员已屏蔽此作品");
        const known = await tx.season.findUnique({
          where: { sourceId: item.sourceId },
        });
        if (!known && !detail)
          throw new AccountError("FORMAT", "条目已被删除，请刷新后重试");
        const season = known || (await saveDetail(tx, detail!));
        await queueSeasonSync(tx, season.sourceId);
        await tx.hongguoImportItem.update({
          where: { id: item.id },
          data: {
            status: existing ? "EXISTS" : "DONE",
            seasonId: season.id,
            error: null,
          },
        });
        await tx.hongguoJob.update({
          where: { id: job.id },
          data: {
            status: "PENDING",
            lease: null,
            lockedUntil: null,
            attempts: 0,
            error: null,
            availableAt: new Date(Date.now() + 1000),
          },
        });
      },
      { timeout: 30000 },
    );
  } catch (e) {
    const failure = importFailure(e, phase);
    console.warn(
      "[hongguo-account] import-check",
      JSON.stringify({ sourceId: item.sourceId, ...failure.diagnostic }),
    );
    if (
      e instanceof SourceReadError &&
      (e.code === "RATE" ||
        e.code === "NETWORK" ||
        (e.code === "HTTP" &&
          [401, 403, 500, 502, 503, 504].includes(e.status || 0)))
    ) {
      throw new AccountError(
        e.code === "RATE" ? "RATE" : "NETWORK",
        failure.message,
      );
    }
    if (
      e instanceof AccountError &&
      ["NETWORK", "RATE", "RISK", "AUTH"].includes(e.kind)
    )
      throw e;
    const missed = phase === "detail" && e instanceof SourceReadError &&
      ((e.code === "MISMATCH" && (e.check?.reason === "SEARCH_MISS" || e.check?.reason === "GENERAL_MISS")) ||
        (e.code === "INCOMPLETE" && e.check?.reason === "DRAMA_MISS"));
    const deferred = missed && job.phase < searchRetryDelays.length;
    // Persist only fixed diagnostics, never an arbitrary upstream/DB error.
    await db.$transaction(async (tx) => {
      await lockUser(tx, binding.userId);
      if (
        !(await tx.hongguoJob.findFirst({
          where: { id: job.id, lease: job.lease, status: "RUNNING" },
        }))
      )
        return;
      await tx.hongguoImportItem.update({
        where: { id: item.id },
        data: {
          status: deferred ? "PENDING"
            : e instanceof SourceReadError && e.code === "UNAVAILABLE" ? "UNAVAILABLE" : "FAILED",
          error: deferred
            ? `${failure.message}，等待第 ${job.phase + 1}/${searchRetryDelays.length} 次自动重试`
            : missed ? `${failure.message}，自动重试已用尽` : failure.message,
        },
      });
      await tx.hongguoJob.update({
        where: { id: job.id },
        data: {
          status: "PENDING",
          ...(deferred ? { seen: { push: item.sourceId } } : {}),
          error: null,
          attempts: 0,
          lease: null,
          lockedUntil: null,
          availableAt: new Date(Date.now() + 1000),
        },
      });
    });
  }
}
export async function processHongguoJobs(adapter: AccountAdapter = official) {
  if (!featureEnabled()) return;
  await processQr(adapter);
  const job = await claimJob();
  if (!job) return;
  try {
    if (job.kind === "SYNC") await syncPage(job, adapter);
    else await importItem(job, adapter);
  } catch (e) {
    const retry =
      e instanceof AccountError && e.kind === "NETWORK" && job.attempts < 2;
    const pause =
      e instanceof AccountError && ["AUTH", "RISK", "RATE"].includes(e.kind);
    await db.$transaction(async (tx) => {
      const current = await tx.hongguoJob.findFirst({
        where: { id: job.id, lease: job.lease },
      });
      if (!current) return;
      await tx.hongguoJob.update({
        where: { id: job.id },
        data: {
          status: retry ? "PENDING" : pause ? "PAUSED" : "FAILED",
          error: safeAccountError(e),
          attempts: { increment: 1 },
          availableAt: new Date(Date.now() + (job.attempts ? 300000 : 60000)),
          lease: null,
          lockedUntil: null,
        },
      });
      if (pause && job.kind === "SYNC") {
        if (e.kind === "AUTH" || e.kind === "RISK")
          await tx.hongguoBinding.update({
            where: { id: job.bindingId },
            data: { status: e.kind === "AUTH" ? "EXPIRED" : "RESTRICTED" },
          });
        await tx.hongguoJob.updateMany({
          where: {
            bindingId: job.bindingId,
            kind: "SYNC",
            status: { in: active },
          },
          data: {
            status: "PAUSED",
            error: safeAccountError(e),
            lease: null,
            lockedUntil: null,
          },
        });
      }
    });
  }
}
