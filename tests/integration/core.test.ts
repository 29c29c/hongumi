import { archiveCover, coverKey, scheduleCoverArchives, queueCover, loadCoverImage } from "../../src/lib/cover-archive";
import { GET as readCover } from "../../src/app/api/covers/[id]/route";
import { getTimeline } from "../../src/lib/timeline";
import { evaluationsHidden, publicEvaluationUser } from "../../src/lib/evaluation-privacy";
import {
  getCatalogue,
  getCatalogueTags,
  catalogueOptions,
} from "../../src/lib/catalogue-list";
import { repairSeriesNames, saveDetail } from "../../src/lib/catalog";
import {
  requestNovel,
  processCatalogJobs,
  recordAdaptation,
  saveNovel,
  visibleNovelCollection,
} from "../../src/lib/novels";
import { novelDetail, invalidateNovelCache } from "../../src/lib/fanqie";
import "dotenv/config";
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { db } from "../../src/lib/db";
import { execute } from "../../src/lib/commands";
import {
  hash,
  passwordHash,
  checkPassword,
  newSession,
  sessionUser,
} from "../../src/lib/auth";
import {
  importSeason,
  subscribe,
  discoverSeries,
  approveCandidate,
  notifyNewSeason,
} from "../../src/lib/catalog";
import { visibleCollection, publicReviews, publicCollectionWhere } from "../../src/lib/queries";
import {
  getProfileCollections,
  profileOptions,
  profileName,
  profileStatusOrder,
} from "../../src/lib/profile";
import { deliverMail } from "../../src/lib/mail";
import { tick } from "../../src/lib/worker";
import type { User, Season, Novel } from "@prisma/client";
if (!process.env.DATABASE_URL?.split("?")[0].endsWith("_test"))
  throw new Error("Integration tests require a dedicated _test database");
const fixture = (
  n: number,
  title = `测试故事第${n}季`,
  producer = "测试制作方",
) => ({
  series_id: `test-season-${n}`,
  title,
  copyright: producer,
  cover: "",
  episode_cnt: 3,
  abstract: "仅用于测试的虚构数据",
});
let identityFixtures: Record<string, object> | undefined;
let regressionSearch = false;
let available = [fixture(1), fixture(2)],
  sourceFail = false;
const sourceCalls: string[] = [];
const server = createServer((req, res) => {
  sourceCalls.push(new URL(req.url!, "http://test").pathname);
  const url = new URL(req.url!, "http://test");
  res.setHeader("content-type", "application/json");
  if (sourceFail && url.pathname !== "/api-key") {
    res.statusCode = 502;
    res.end("{}");
    return;
  }
  if (url.pathname === "/api-key") {
    res.end(JSON.stringify({ api_key: "test-key" }));
    return;
  }
  if (url.pathname === "/api/search/result") {
    res.end(JSON.stringify({
      searchList: available.map((s, i) => ({ video_data: {
        series_id: `99000000000000000${i}`, series_title: s.title,
        episode_cnt: s.episode_cnt, series_cover: "", copyright: s.copyright,
      } })), hasMore: false, nextOffset: 10,
    }));
    return;
  }
  if (url.pathname === "/season-identity") {
    const identity =
      identityFixtures?.[url.searchParams.get("series_id") || ""];
    if (!identity) {
      res.statusCode = 404;
      res.end("{}");
      return;
    }
    res.end(JSON.stringify(identity));
    return;
  }
  if (url.pathname === "/search") {
    res.end(
      JSON.stringify({
        results: regressionSearch
          ? /(?:第二季|2)/.test(url.searchParams.get("q") || "")
            ? available
            : available.slice(0, 1)
          : available,
        has_more: false,
        next_offset: available.length,
      }),
    );
    return;
  }
  if (url.pathname === "/seasons") {
    res.end(
      JSON.stringify({
        seasons: regressionSearch
          ? []
          : available.filter(
              (s) => s.series_id !== url.searchParams.get("series_id"),
            ),
      }),
    );
    return;
  }
  if (url.pathname === "/episodes") {
    const item = available.find(
      (s) => s.series_id === url.searchParams.get("series_id"),
    );
    if (!item) {
      res.statusCode = 404;
      res.end("{}");
      return;
    }
    res.end(
      JSON.stringify({
        meta: regressionSearch ? { ...item, copyright: "" } : item,
        episodes: [1, 2, 3].map((n) => ({
          vid: `${item.series_id}-ep${n}`,
          index: n,
          title: `第${n}集`,
          duration: 90,
        })),
      }),
    );
    return;
  }
  res.statusCode = 404;
  res.end("{}");
});
let admin: User,
  a: User,
  b: User,
  seasonId: string,
  seriesId: string,
  episodeId: string;
before(async () => {
  await db.$executeRawUnsafe(
    'TRUNCATE "CoverAsset", "CatalogBlock", "CatalogJob", "Novel", "User", "Invitation", "Series", "Season", "Episode", "Collection", "Progress", "Review", "Subscription", "SeasonCandidate", "Notification", "MailJob", "Session", "AuthToken", "RateLimit", "JobRun" CASCADE',
  );
  await db.quarterControl.upsert({ where: { id: "global" }, create: { id: "global", paused: false }, update: { paused: false } });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.HONGGUO_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.HONGGUO_WEB_URL = process.env.HONGGUO_URL;
  const p = await passwordHash("integration-password");
  admin = await db.user.create({
    data: {
      username: "testadmin",
      email: "admin@test.invalid",
      passwordHash: p,
      role: "ADMIN",
      verifiedAt: new Date(),
    },
  });
  a = await db.user.create({
    data: {
      username: "alice",
      email: "alice@test.invalid",
      passwordHash: p,
      verifiedAt: new Date(),
    },
  });
  b = await db.user.create({
    data: {
      username: "bob",
      email: "bob@test.invalid",
      passwordHash: p,
      verifiedAt: new Date(),
    },
  });
  const [season, sameSeason] = await Promise.all([
    importSeason("test-season-1"),
    importSeason("test-season-1"),
  ]);
  assert.equal(season.id, sameSeason.id);
  assert.equal(await db.series.count(), 1);
  seasonId = season.id;
  seriesId = season.seriesId;
  episodeId = (
    await db.episode.findFirstOrThrow({
      where: { seasonId },
      orderBy: { number: "asc" },
    })
  ).id;
});
after(async () => {
  await db.$disconnect();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});
test("密码、会话与邀请码并发消费；邮箱验证一次性", async () => {
  assert.equal(
    await checkPassword("integration-password", a.passwordHash),
    true,
  );
  assert.equal(await checkPassword("wrong", a.passwordHash), false);
  const session = await newSession(a.id);
  assert.equal((await sessionUser(session.token))?.id, a.id);
  assert.equal(await sessionUser("wrong"), null);
  await db.invitation.create({
    data: {
      hash: hash("one-use-invite"),
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  const results = await Promise.allSettled(
    [1, 2].map((i) =>
      execute(
        "register",
        {
          email: `invite${i}@test.invalid`,
          username: `invite${i}`,
          password: "valid-long-password",
          invitation: "one-use-invite",
        },
        null,
      ),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const mail = await db.mailJob.findFirstOrThrow({
    where: { subject: "验证你的 Hongumi 邮箱" },
  });
  const token = new URL(mail.text.match(/http[^\s]+/)![0]).searchParams.get(
    "token",
  )!;
  await execute("verify", { token }, null);
  await assert.rejects(() => execute("verify", { token }, null));
  const newUser = await db.user.findUniqueOrThrow({
    where: { email: mail.to },
  });
  assert.ok(newUser.verifiedAt);
});
test("私密收藏、长评、单集吐槽不从公开查询暴露，归属由会话决定", async () => {
  await execute(
    "collection",
    {
      seasonId,
      status: "DOING",
      rating: 9,
      private: true,
      comment: "私密短评",
    },
    a,
  );
  await execute("episode.comment", { episodeId, comment: "私密单集吐槽" }, a);
  await execute(
    "review",
    { seasonId, title: "私密长评", body: "仅所有者可见" },
    a,
  );
  assert.equal(await visibleCollection(a.id, seasonId, b.id), null);
  assert.ok(await visibleCollection(a.id, seasonId, a.id));
  assert.equal((await publicReviews(seasonId)).length, 0);
  assert.equal(
    await db.progress.count({
      where: {
        episodeId,
        user: { collections: { some: { seasonId, private: false } } },
      },
    }),
    0,
  );
  await execute("progress", { episodeId, watched: true, userId: a.id }, b);
  assert.equal(
    (
      await db.progress.findUniqueOrThrow({
        where: { userId_episodeId: { userId: a.id, episodeId } },
      })
    ).watched,
    false,
  );
  assert.equal(
    (
      await db.progress.findUniqueOrThrow({
        where: { userId_episodeId: { userId: b.id, episodeId } },
      })
    ).watched,
    true,
  );
  await assert.rejects(
    () => execute("admin.invite", { maxUses: 1 }, b),
    /管理员/,
  );
  await assert.rejects(
    () => execute("progress", { episodeId, watched: true }, null),
    /登录/,
  );
});
test("进度、评分和评价分别保存，批量看到这里可撤销单集", async () => {
  const third = await db.episode.findFirstOrThrow({
    where: { seasonId, number: 3 },
  });
  await execute("progress.until", { episodeId: third.id }, a);
  assert.equal(
    await db.progress.count({
      where: { userId: a.id, episode: { seasonId }, watched: true },
    }),
    3,
  );
  await execute("progress", { episodeId, watched: false }, a);
  assert.equal(
    await db.progress.count({
      where: { userId: a.id, episode: { seasonId }, watched: true },
    }),
    2,
  );
  const c = await db.collection.findUniqueOrThrow({
    where: { userId_seasonId: { userId: a.id, seasonId } },
  });
  assert.equal(c.rating, 9);
  assert.equal(c.comment, "私密短评");
  assert.equal(c.status, "DOING");
  await execute(
    "collection",
    {
      seasonId,
      status: "DONE",
      rating: 8,
      private: false,
      comment: "公开短评",
    },
    a,
  );
  assert.equal((await publicReviews(seasonId)).length, 1);
  assert.equal(
    (
      await db.progress.findUniqueOrThrow({
        where: { userId_episodeId: { userId: a.id, episodeId } },
      })
    ).comment,
    "私密单集吐槽",
  );
});
test("首次订阅建立基线不发历史通知，新季并发检查只通知一次", async () => {
  await subscribe(a.id, seriesId);
  assert.equal(await db.notification.count({ where: { userId: a.id } }), 0);
  const second = await db.season.findUniqueOrThrow({
    where: { sourceId: "test-season-2" },
  });
  assert.equal(second.seriesId, seriesId);
  available.push(fixture(3));
  await Promise.all([discoverSeries(seriesId), discoverSeries(seriesId)]);
  assert.equal(await db.notification.count({ where: { userId: a.id } }), 1);
  assert.equal(
    await db.mailJob.count({
      where: { dedupeKey: { startsWith: "notification:" } },
    }),
    1,
  );
  await discoverSeries(seriesId);
  assert.equal(await db.notification.count({ where: { userId: a.id } }), 1);
  assert.equal(
    await db.collection.count({
      where: { userId: a.id, season: { sourceId: "test-season-3" } },
    }),
    0,
  );
});
test("相似剧名、缺制作方、编号冲突待审；拒绝后不重复提交", async () => {
  available.push(
    fixture(4, "测试故事4", ""),
    fixture(5, "测试故事第二季", "测试制作方"),
  );
  await discoverSeries(seriesId);
  const pending = await db.seasonCandidate.findMany({
    where: { seriesId, status: "PENDING" },
  });
  assert.equal(pending.length, 2);
  const rejected = pending.find((c) => c.sourceId === "test-season-5")!;
  await execute("admin.reject", { id: rejected.id }, admin);
  await discoverSeries(seriesId);
  assert.equal(
    (await db.seasonCandidate.findUniqueOrThrow({ where: { id: rejected.id } }))
      .status,
    "REJECTED",
  );
  const fourth = pending.find((c) => c.sourceId === "test-season-4")!;
  await approveCandidate(fourth.id, 4);
  assert.equal(await db.notification.count({ where: { userId: a.id } }), 2);
  await assert.rejects(() => approveCandidate(fourth.id));
});
test("上游故障保存错误，不改变已同步数据，不误判无更新", async () => {
  sourceFail = true;
  const before = await db.series.findUniqueOrThrow({ where: { id: seriesId } });
  await assert.rejects(() => discoverSeries(seriesId), /暂不可用/);
  const after = await db.series.findUniqueOrThrow({ where: { id: seriesId } });
  assert.equal(after.lastCheckedAt?.getTime(), before.lastCheckedAt?.getTime());
  assert.ok(after.syncError);
  assert.equal(
    (
      await db.collection.findUniqueOrThrow({
        where: { userId_seasonId: { userId: a.id, seasonId } },
      })
    ).rating,
    8,
  );
  sourceFail = false;
});
test("管理员纠正关联保留进度和评价，通知私有且仅可标记自己的", async () => {
  const target = await db.series.create({
    data: { title: "纠正系列", normalizedTitle: "纠正系列" },
  });
  await execute(
    "admin.move",
    { seasonId, seriesId: target.id, number: 1 },
    admin,
  );
  assert.equal(
    await db.progress.count({ where: { userId: a.id, episode: { seasonId } } }),
    3,
  );
  assert.equal(await db.review.count({ where: { userId: a.id, seasonId } }), 1);
  const n = await db.notification.findFirstOrThrow({ where: { userId: a.id } });
  await execute("notification.read", { id: n.id }, b);
  assert.equal(
    (await db.notification.findUniqueOrThrow({ where: { id: n.id } })).readAt,
    null,
  );
  await execute("notification.read", { id: n.id }, a);
  assert.ok(
    (await db.notification.findUniqueOrThrow({ where: { id: n.id } })).readAt,
  );
});
test("并发邮件 worker 不重复领取；任务重启不重复创建通知", async () => {
  const before = await db.notification.count();
  await Promise.all([deliverMail(), deliverMail()]);
  assert.equal(await db.mailJob.count({ where: { sentAt: null } }), 0);
  await tick();
  await tick();
  assert.equal(await db.notification.count(), before);
  assert.ok(await db.jobRun.count({ where: { finishedAt: { not: null } } }));
});
test("密码找回使旧会话失效并且令牌不可重用", async () => {
  const session = await newSession(b.id);
  await execute("request-reset", { email: b.email }, null);
  const mail = await db.mailJob.findFirstOrThrow({
    where: { to: b.email, subject: "重设 Hongumi 密码" },
  });
  const token = new URL(mail.text.match(/http[^\s]+/)![0]).searchParams.get(
    "token",
  )!;
  await execute("reset", { token, password: "new-long-test-password" }, null);
  assert.equal(await sessionUser(session.token), null);
  await assert.rejects(() =>
    execute("reset", { token, password: "new-long-test-password" }, null),
  );
  assert.equal(
    await checkPassword(
      "new-long-test-password",
      (await db.user.findUniqueOrThrow({ where: { id: b.id } })).passwordHash,
    ),
    true,
  );
});
test("最后一个季条目合并后迁移订阅、保留基线和旧系列跳转", async () => {
  available.push(fixture(6, "独立测试剧第一季"));
  const solo = await importSeason("test-season-6");
  await db.subscription.create({
    data: {
      userId: b.id,
      seriesId: solo.seriesId,
      baselineIds: [solo.sourceId],
    },
  });
  const before = await db.notification.count({ where: { userId: b.id } });
  await execute(
    "admin.move",
    { seasonId: solo.id, seriesId, number: 6 },
    admin,
  );
  const old = await db.series.findUniqueOrThrow({
    where: { id: solo.seriesId },
  });
  assert.equal(old.mergedIntoId, seriesId);
  assert.equal(
    await db.subscription.count({ where: { seriesId: solo.seriesId } }),
    0,
  );
  const transferred = await db.subscription.findUniqueOrThrow({
    where: { userId_seriesId: { userId: b.id, seriesId } },
  });
  assert.ok(transferred.baselineIds.includes("test-season-6"));
  assert.equal(
    await db.notification.count({ where: { userId: b.id } }),
    before,
  );
  await assert.rejects(() => subscribe(b.id, solo.seriesId), /已合并/);
});
test("关闭邮件提醒后只发站内通知", async () => {
  await execute("settings", { emailNotifications: false }, b);
  const before = await db.mailJob.count({
    where: { to: b.email, dedupeKey: { startsWith: "notification:" } },
  });
  available.push(fixture(7));
  await discoverSeries(seriesId);
  assert.ok(await db.notification.count({ where: { userId: b.id } }));
  assert.equal(
    await db.mailJob.count({
      where: { to: b.email, dedupeKey: { startsWith: "notification:" } },
    }),
    before,
  );
});
test("SMTP 失败持久化退避、五次停止重试，管理员可恢复投递", async () => {
  const original = process.env.SMTP_PORT;
  process.env.SMTP_PORT = "1";
  const job = await db.mailJob.create({
    data: {
      dedupeKey: "test:retry",
      to: "smtp@test.invalid",
      subject: "集成测试邮件",
      text: "仅发送到本地测试收信器",
    },
  });
  try {
    await deliverMail();
    let failed = await db.mailJob.findUniqueOrThrow({ where: { id: job.id } });
    assert.equal(failed.attempts, 1);
    assert.ok(failed.lastError);
    assert.ok(failed.availableAt > new Date());
    await db.mailJob.update({
      where: { id: job.id },
      data: { attempts: 4, availableAt: new Date() },
    });
    await deliverMail();
    failed = await db.mailJob.findUniqueOrThrow({ where: { id: job.id } });
    assert.equal(failed.attempts, 5);
    assert.ok(failed.failedAt);
  } finally {
    process.env.SMTP_PORT = original;
  }
  await execute("admin.retry-mail", { id: job.id }, admin);
  await deliverMail();
  assert.ok(
    (await db.mailJob.findUniqueOrThrow({ where: { id: job.id } })).sentAt,
  );
});

test("个人主页五类分组、评分/短评/长评、进度和访客统计遵守私密设置", async () => {
  const owner = await db.user.create({
    data: {
      username: "profile-owner",
      email: "profile@test.invalid",
      passwordHash: a.passwordHash,
      verifiedAt: new Date(),
    },
  });
  const series = await db.series.create({
    data: { title: "个人主页测试", normalizedTitle: "个人主页测试" },
  });
  const titles = ["D测试", "C测试", "B测试", "A测试", "E测试", "PRIVATE条目"];
  const ratings = [8, 2, 6, null, 9, 10];
  for (let index = 0; index < titles.length; index++) {
    const season = await db.season.create({
      data: {
        seriesId: series.id,
        sourceId: `profile-${index}`,
        title: titles[index],
        episodeCount: 2,
        episodes: {
          create: [
            { sourceId: `profile-${index}-1`, number: 1 },
            { sourceId: `profile-${index}-2`, number: 2 },
          ],
        },
      },
    });
    await db.collection.create({
      data: {
        userId: owner.id,
        seasonId: season.id,
        status: index === 5 ? "DONE" : profileStatusOrder[index],
        private: index === 5,
        rating: ratings[index],
        comment: index === 5 ? "私密评价不应泄露" : "公开短评",
      },
    });
    if (index === 0 || index === 5) {
      await db.review.create({
        data: {
          userId: owner.id,
          seasonId: season.id,
          title: index === 5 ? "私密长评" : "公开长评",
          body: "长评正文",
        },
      });
      const episode = await db.episode.findFirstOrThrow({
        where: { seasonId: season.id },
      });
      await db.progress.create({
        data: { userId: owner.id, episodeId: episode.id, watched: true },
      });
    }
  }
  const publicProfile = await getProfileCollections(
    owner.id,
    b.id,
    profileOptions({}),
  );
  assert.equal(publicProfile.total, 5);
  assert.equal(publicProfile.counts.DONE, 1);
  assert.equal(publicProfile.averageRating, 6.25);
  assert.equal(publicProfile.ratingCount, 4);
  assert.equal(publicProfile.sections.length, 5);
  const doing = publicProfile.sections.find((s) => s.status === "DOING")!
    .items[0];
  assert.equal(doing.watched, 1);
  assert.equal(doing.comment, "公开短评");
  assert.equal(doing.review?.title, "公开长评");
  assert.ok(!JSON.stringify(publicProfile).includes("PRIVATE条目"));
  assert.ok(!JSON.stringify(publicProfile).includes("私密长评"));
  const own = await getProfileCollections(
    owner.id,
    owner.id,
    profileOptions({}),
  );
  assert.equal(own.total, 6);
  assert.equal(own.counts.DONE, 2);
  assert.equal(own.averageRating, 7);
  for (const status of profileStatusOrder) {
    const filtered = await getProfileCollections(
      owner.id,
      undefined,
      profileOptions({ status }),
    );
    assert.ok(
      filtered.sections[0].items.every(
        (c) => c.status === status && !c.private,
      ),
    );
  }
  const byRating = await getProfileCollections(
    owner.id,
    undefined,
    profileOptions({ status: "ALL", sort: "rating" }),
  );
  assert.deepEqual(
    byRating.sections[0].items.map((c) => c.rating),
    [9, 8, 6, 2, null],
  );
  const byTitle = await getProfileCollections(
    owner.id,
    undefined,
    profileOptions({ status: "ALL", sort: "title" }),
  );
  assert.deepEqual(
    byTitle.sections[0].items.map((c) => c.season.title),
    ["A测试", "B测试", "C测试", "D测试", "E测试"],
  );
  assert.equal(
    profileOptions({ status: "__proto__", sort: "unknown", page: "1.8" })
      .status,
    undefined,
  );
  assert.equal(profileName(encodeURIComponent("管理员")), "管理员");
  assert.equal(profileName("管理员"), "管理员");
  assert.equal(profileOptions({ page: "NaN" }).page, 1);
  assert.equal(profileOptions({ page: "-2" }).page, 1);
});
test("个人收藏分页稳定保留分类，空分类与越界页可访问", async () => {
  const owner = await db.user.findUniqueOrThrow({
    where: { username: "profile-owner" },
  });
  const series = await db.series.findFirstOrThrow({
    where: { title: "个人主页测试" },
  });
  for (let i = 0; i < 21; i++) {
    const season = await db.season.create({
      data: {
        sourceId: `profile-page-${i}`,
        title: `分页测试${i}`,
        seriesId: series.id,
      },
    });
    await db.collection.create({
      data: { userId: owner.id, seasonId: season.id, status: "WISH" },
    });
  }
  const first = await getProfileCollections(
    owner.id,
    undefined,
    profileOptions({ status: "WISH", sort: "rating" }),
  );
  const second = await getProfileCollections(
    owner.id,
    undefined,
    profileOptions({ status: "WISH", sort: "rating", page: "2" }),
  );
  assert.equal(first.filteredTotal, 22);
  assert.equal(first.sections[0].items.length, 20);
  assert.equal(second.sections[0].items.length, 2);
  assert.ok(
    !second.sections[0].items.some((c) =>
      first.sections[0].items.some((item) => item.id === c.id),
    ),
  );
  const beyond = await getProfileCollections(
    owner.id,
    undefined,
    profileOptions({ status: "WISH", page: "999" }),
  );
  assert.equal(beyond.page, 2);
  const empty = await getProfileCollections(
    b.id,
    undefined,
    profileOptions({ status: "ON_HOLD" }),
  );
  assert.equal(empty.sections[0].items.length, 0);
});

test("普通搜索漏续季时补查中文季数/裸数字，收录第一季即关联其余季度", async () => {
  const old = available;
  regressionSearch = true;
  available = [
    fixture(90, "回归测试！", "回归制作方"),
    fixture(91, "回归测试！第二季", "回归制作方"),
    fixture(92, "回归测试！第三季", "回归制作方"),
    fixture(93, "回归测试！第四季", "回归制作方"),
  ];
  try {
    const { searchSource, searchSourcePage } = await import(
      "../../src/lib/upstream"
    );
    assert.equal((await searchSourcePage("回归测试")).items.length, 1);
    assert.equal((await searchSource("回归测试")).items.length, 4);
    const first = await importSeason("test-season-90");
    const seasons = await db.season.findMany({
      where: { seriesId: first.seriesId },
      orderBy: { number: "asc" },
    });
    assert.deepEqual(
      seasons.map((s) => s.number),
      [1, 2, 3, 4],
    );
    assert.equal(
      await db.subscription.count({ where: { seriesId: first.seriesId } }),
      0,
    );
    await db.season.update({
      where: { sourceId: "test-season-91" },
      data: { producer: "" },
    });
    await importSeason("test-season-91", "回归测试");
    assert.equal(
      (
        await db.season.findUniqueOrThrow({
          where: { sourceId: "test-season-91" },
        })
      ).producer,
      "回归制作方",
    );
    assert.equal(
      (
        await db.season.findUniqueOrThrow({
          where: { sourceId: "test-season-91" },
        })
      ).seriesId,
      first.seriesId,
    );
    assert.equal(
      await db.season.count({ where: { seriesId: first.seriesId } }),
      4,
    );
  } finally {
    regressionSearch = false;
    available = old;
  }
});

const novelSource = "9000000000000000001";
const dramaSources = ["9000000000000000002", "9000000000000000003"];
let novelFailure = false;
const actualFetch = globalThis.fetch;
function mockFanqie() {
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (
      ![
        "reading.snssdk.com",
        "fanqienovel.com",
        "api5-normal-sinfonlineb.fqnovel.com",
      ].includes(url.hostname)
    )
      return actualFetch(input, init);
    if (novelFailure) return new Response("", { status: 502 });
    const bid = url.searchParams.get("book_id");
    if (url.pathname.includes("bookapi/detail")) {
      const isNovel = bid === novelSource;
      return Response.json({
        code: 0,
        data: {
          book_id: bid,
          book_name: isNovel ? "集成测试原作" : "集成测试不同改编",
          genre: isNovel ? "0" : "203",
          related_bookids: JSON.stringify({
            "1967": isNovel
              ? { "203": [dramaSources[0]] }
              : { "0": [novelSource] },
          }),
        },
      });
    }
    if (url.pathname.includes("/page/"))
      return new Response(
        "window.__INITIAL_STATE__=" +
          JSON.stringify({
            page: {
              bookId: novelSource,
              bookName: "集成测试原作",
              author: "测试作者",
              abstract: "这是测试数据",
              chapterTotal: 3,
              wordNumber: 10000,
              creationStatus: 1,
              categoryV2: JSON.stringify([
                { Name: "现代言情" },
                { Name: "甜宠" },
              ]),
            },
          }) +
          ";",
      );
    if (url.pathname.includes("directory/detail"))
      return Response.json({
        code: 0,
        data: {
          volumeNameList: ["测试第一卷"],
          chapterListWithVolume: [
            [1, 2, 3].map((n) => ({
              itemId: `900000000000000001${n}`,
              title: `测试第${n}章`,
            })),
          ],
        },
      });
    if (url.pathname.includes("video/timepoint"))
      return Response.json({
        code: 0,
        data: { NovelToVideoMap: { one: [{ series_id: dramaSources[1] }] } },
      });
    throw new Error(`Unexpected fixture URL ${url.pathname}`);
  };
}
let novelId: string;
test("原作官方单向关系和章节映射全部导入，双向去重、循环终止且不误发通知", async () => {
  mockFanqie();
  const old = available;
  available = dramaSources.map((series_id, i) => ({
    ...fixture(1, `改编版本${i + 1}`),
    series_id,
  }));
  try {
    const before = await db.notification.count();
    const [n, same] = await Promise.all([
      requestNovel(novelSource),
      requestNovel(novelSource),
    ]);
    novelId = n.id;
    assert.equal(n.id, same.id);
    await Promise.all([processCatalogJobs(20), processCatalogJobs(20)]);
    const result = await db.novel.findUniqueOrThrow({
      where: { id: novelId },
      include: { chapters: true, adaptations: { include: { season: true } } },
    });
    assert.equal(result.title, "集成测试原作");
    assert.equal(result.chapters.length, 3);
    assert.equal(result.adaptations.length, 2);
    assert.ok(result.adaptations.every((r) => r.season));
    assert.notEqual(
      result.adaptations[0].season!.seriesId,
      result.adaptations[1].season!.seriesId,
    );
    assert.equal(
      await db.catalogJob.count({ where: { status: "PENDING" } }),
      0,
    );
    assert.equal(await db.notification.count(), before);
    assert.equal(
      await db.collection.count({
        where: { season: { sourceId: { in: dramaSources } } },
      }),
      0,
    );
    await processCatalogJobs(10);
    assert.equal(await db.adaptation.count({ where: { novelId } }), 2);
  } finally {
    available = old;
    globalThis.fetch = actualFetch;
  }
});
test("手动否决在官方再次发现时保留，普通用户不能修改共享关系", async () => {
  const relation = await db.adaptation.findFirstOrThrow({ where: { novelId } });
  await assert.rejects(
    () => execute("admin.novel.unlink", { id: relation.id }, a),
    /管理员/,
  );
  await execute("admin.novel.unlink", { id: relation.id }, admin);
  await recordAdaptation(
    novelId,
    relation.sourceId,
    "official-detail",
    relation.seasonId!,
  );
  assert.equal(
    (await db.adaptation.findUniqueOrThrow({ where: { id: relation.id } }))
      .rejected,
    true,
  );
  await execute(
    "admin.novel.link",
    { seasonId: relation.seasonId, text: novelSource },
    admin,
  );
  assert.equal(
    (await db.adaptation.findUniqueOrThrow({ where: { id: relation.id } }))
      .rejected,
    false,
  );
});
test("小说整本评分、章节进度和隐私独立；越权字段不能修改他人的记录", async () => {
  const chapters = await db.novelChapter.findMany({
    where: { novelId },
    orderBy: { number: "asc" },
  });
  await execute(
    "novel.collection",
    {
      novelId,
      status: "ON_HOLD",
      rating: 8,
      private: true,
      comment: "私密整本短评",
      userId: b.id,
    },
    a,
  );
  await execute("novel.progress.until", { chapterId: chapters[1].id }, a);
  await execute(
    "novel.chapter.comment",
    { chapterId: chapters[0].id, comment: "私密章节吐槽" },
    a,
  );
  await execute(
    "novel.review",
    { novelId, title: "私密小说长评", body: "仅本人可见" },
    a,
  );
  assert.equal((await visibleNovelCollection(a.id, novelId, a.id))?.rating, 8);
  assert.equal(
    (await visibleNovelCollection(a.id, novelId, a.id))?.status,
    "ON_HOLD",
  );
  assert.equal(await visibleNovelCollection(a.id, novelId, b.id), null);
  assert.equal(
    await db.novelCollection.count({ where: { userId: b.id, novelId } }),
    0,
  );
  assert.equal(
    await db.novelProgress.count({
      where: { userId: a.id, read: true, chapter: { novelId } },
    }),
    2,
  );
  assert.equal(
    await db.novelReview.count({
      where: {
        novelId,
        user: { novelCollections: { some: { novelId, private: false } } },
      },
    }),
    0,
  );
  await execute(
    "novel.progress",
    { chapterId: chapters[0].id, read: false },
    a,
  );
  assert.equal(
    (
      await db.novelProgress.findUniqueOrThrow({
        where: {
          userId_chapterId: { userId: a.id, chapterId: chapters[0].id },
        },
      })
    ).comment,
    "私密章节吐槽",
  );
});
test("目录改序和上游缺章保留章节 ID、已读和吐槽", async () => {
  mockFanqie();
  try {
    const detail = await novelDetail(novelSource);
    assert.deepEqual(detail.tags, ["现代言情", "甜宠"]);
    const old = await db.novelChapter.findFirstOrThrow({
      where: { novelId },
      orderBy: { number: "asc" },
    });
    await saveNovel({
      ...detail,
      chapters: detail.chapters
        .slice(0, 2)
        .reverse()
        .map((c, i) => ({ ...c, number: i + 1 })),
      chapterCount: 2,
    });
    assert.equal(await db.novelChapter.count({ where: { novelId } }), 3);
    assert.equal(
      (
        await db.novelProgress.findUniqueOrThrow({
          where: { userId_chapterId: { userId: a.id, chapterId: old.id } },
        })
      ).comment,
      "私密章节吐槽",
    );
    await saveNovel(detail);
  } finally {
    globalThis.fetch = actualFetch;
  }
});
test("上游失败持久化三次后停止、管理员恢复和租约过期恢复，旧数据不清空", async () => {
  mockFanqie();
  novelFailure = true;
  try {
    await requestNovel(novelSource);
    for (let i = 0; i < 3; i++) {
      await db.catalogJob.updateMany({
        where: { status: "PENDING" },
        data: { availableAt: new Date(0) },
      });
      await processCatalogJobs(20);
    }
    const failed = await db.catalogJob.findFirstOrThrow({
      where: { status: "FAILED", sourceId: novelSource, kind: "novel" },
    });
    assert.equal(failed.attempts, 3);
    const n = await db.novel.findUniqueOrThrow({ where: { id: novelId } });
    assert.ok(n.syncError);
    assert.equal(n.title, "集成测试原作");
    assert.equal(await db.novelChapter.count({ where: { novelId } }), 3);
    novelFailure = false;
    invalidateNovelCache(novelSource);
    await execute("admin.novel.retry", { id: failed.id }, admin);
    await db.catalogJob.update({
      where: { id: failed.id },
      data: { status: "RUNNING:crashed-worker", lockedUntil: new Date(0) },
    });
    await processCatalogJobs(20);
    assert.equal(
      (await db.catalogJob.findUniqueOrThrow({ where: { id: failed.id } }))
        .status,
      "DONE",
    );
    assert.equal(
      (await db.novel.findUniqueOrThrow({ where: { id: novelId } })).syncError,
      null,
    );
  } finally {
    novelFailure = false;
    globalThis.fetch = actualFetch;
  }
});
test("移除小说收藏会删除本人进度和长评，不删除条目或改编关系", async () => {
  await execute("novel.collection.remove", { novelId }, a);
  assert.equal(
    await db.novelProgress.count({
      where: { userId: a.id, chapter: { novelId } },
    }),
    0,
  );
  assert.equal(
    await db.novelReview.count({ where: { userId: a.id, novelId } }),
    0,
  );
  assert.ok(await db.novel.findUnique({ where: { id: novelId } }));
  assert.equal(await db.adaptation.count({ where: { novelId } }), 2);
});

test("优先官方合集与季号归档裸数字续作，不合并同名的另一官方合集", async () => {
  const old = available;
  available = [
    fixture(100, "官方关系"),
    fixture(101, "官方关系2", "另一制作方"),
    fixture(102, "官方关系第二季"),
  ];
  identityFixtures = {};
  available.forEach(
    (item, i) =>
      (identityFixtures![item.series_id] = {
        series_id: item.series_id,
        related_album_id:
          i === 2 ? "9000000000000000002" : "9000000000000000001",
        season_index: i === 0 ? 1 : 2,
        content_type: "1004",
        ai_usage_type: "1",
      }),
  );
  try {
    const first = await importSeason("test-season-100");
    const seasons = await db.season.findMany({
      where: { seriesId: first.seriesId },
      orderBy: { number: "asc" },
    });
    assert.deepEqual(
      seasons.map((s) => s.sourceId),
      ["test-season-100", "test-season-101"],
    );
    assert.deepEqual(
      seasons.map((s) => s.number),
      [1, 2],
    );
    const rejected = await db.seasonCandidate.findUniqueOrThrow({
      where: {
        seriesId_sourceId: {
          seriesId: first.seriesId,
          sourceId: "test-season-102",
        },
      },
    });
    assert.equal(rejected.status, "PENDING");
    assert.match(rejected.reason, /官方合集/);
  } finally {
    available = old;
    identityFixtures = undefined;
  }
});

test("个人说明仅修改本人；时间胶囊记录活动并隐藏私密快照和私密收藏", async () => {
  const owner = await db.user.create({
    data: {
      username: "capsule-owner",
      email: "capsule@test.invalid",
      passwordHash: a.passwordHash,
      verifiedAt: new Date(),
    },
  });
  await execute(
    "profile.bio",
    { bio: "第一行\n<script>仅作文字</script>", userId: b.id },
    owner,
  );
  assert.equal(
    (await db.user.findUniqueOrThrow({ where: { id: owner.id } })).bio,
    "第一行\n<script>仅作文字</script>",
  );
  assert.notEqual(
    (await db.user.findUniqueOrThrow({ where: { id: b.id } })).bio,
    "第一行\n<script>仅作文字</script>",
  );
  const series = await db.series.create({
    data: { title: "胶囊测试", normalizedTitle: "胶囊测试" },
  });
  const season = await db.season.create({
    data: {
      sourceId: "capsule-season",
      seriesId: series.id,
      title: "胶囊剧",
      episodeCount: 2,
      episodes: {
        create: [
          { sourceId: "capsule-ep1", number: 1 },
          { sourceId: "capsule-ep2", number: 2 },
        ],
      },
    },
  });
  const ep = await db.episode.findFirstOrThrow({
    where: { seasonId: season.id },
  });
  await execute(
    "collection",
    {
      seasonId: season.id,
      status: "DOING",
      rating: 8,
      comment: "公开收藏评价",
    },
    owner,
  );
  await execute("progress", { episodeId: ep.id, watched: true }, owner);
  await execute(
    "episode.comment",
    { episodeId: ep.id, comment: "公开单集吐槽" },
    owner,
  );
  await execute(
    "review",
    { seasonId: season.id, title: "公开长评标题", body: "长评正文" },
    owner,
  );
  await execute("timeline.post", { body: "公开文字状态", userId: b.id }, owner);
  await execute(
    "timeline.post",
    { body: "私密文字状态", private: true },
    owner,
  );
  let publicFeed = await getTimeline(owner.id, undefined);
  assert.equal(publicFeed.total, 5);
  assert.ok(!JSON.stringify(publicFeed).includes("私密文字状态"));
  assert.equal((await getTimeline(owner.id, owner.id)).total, 6);
  await execute(
    "collection",
    {
      seasonId: season.id,
      status: "DOING",
      rating: 8,
      comment: "公开收藏评价",
      private: true,
    },
    owner,
  );
  publicFeed = await getTimeline(owner.id, b.id);
  assert.equal(publicFeed.total, 1);
  assert.equal(publicFeed.events[0].body, "公开文字状态");
  await execute(
    "episode.comment",
    { episodeId: ep.id, comment: "私密时期的内容" },
    owner,
  );
  await execute(
    "collection",
    {
      seasonId: season.id,
      status: "DOING",
      rating: 8,
      comment: "公开收藏评价",
      private: false,
    },
    owner,
  );
  assert.ok(
    !JSON.stringify(await getTimeline(owner.id, b.id)).includes(
      "私密时期的内容",
    ),
  );
  const post = await db.timelineEvent.findFirstOrThrow({
    where: { userId: owner.id, body: "公开文字状态" },
  });
  await execute("timeline.remove", { id: post.id }, b);
  assert.ok(await db.timelineEvent.findUnique({ where: { id: post.id } }));
  await execute("timeline.remove", { id: post.id }, owner);
  assert.equal(
    await db.timelineEvent.findUnique({ where: { id: post.id } }),
    null,
  );
  const before = await db.timelineEvent.count({ where: { userId: owner.id } });
  await execute("progress", { episodeId: ep.id, watched: true }, owner);
  assert.equal(
    await db.timelineEvent.count({ where: { userId: owner.id } }),
    before,
  );
  await db.timelineEvent.createMany({
    data: Array.from({ length: 21 }, (_, i) => ({
      userId: owner.id,
      kind: "POST",
      label: "状态",
      body: `分页状态${i}`,
    })),
  });
  const page1 = await getTimeline(owner.id, owner.id, "comments", 1),
    page2 = await getTimeline(owner.id, owner.id, "comments", 2);
  assert.equal(page1.events.length, 20);
  assert.ok(page2.events.length);
  assert.ok(!page1.events.some((e) => page2.events.some((n) => e.id === n.id)));
});
test("小说时间胶囊去重批量进度、清除章节吐槽且遵守收藏隐私", async () => {
  const novel = await db.novel.create({
    data: {
      sourceId: "capsule-novel",
      title: "胶囊小说",
      chapterCount: 2,
      chapters: {
        create: [
          { sourceId: "capsule-chapter-1", number: 1, title: "第一章" },
          { sourceId: "capsule-chapter-2", number: 2, title: "第二章" },
        ],
      },
    },
  });
  const chapter = await db.novelChapter.findFirstOrThrow({
    where: { novelId: novel.id },
    orderBy: { number: "desc" },
  });
  await execute(
    "novel.collection",
    { novelId: novel.id, status: "DOING", rating: 9, private: true },
    a,
  );
  await execute("novel.progress.until", { chapterId: chapter.id }, a);
  const count = await db.timelineEvent.count({
    where: { userId: a.id, novelId: novel.id },
  });
  await execute("novel.progress.until", { chapterId: chapter.id }, a);
  assert.equal(
    await db.timelineEvent.count({
      where: { userId: a.id, novelId: novel.id },
    }),
    count,
  );
  await execute(
    "novel.chapter.comment",
    { chapterId: chapter.id, comment: "删除后不得留在动态" },
    a,
  );
  assert.ok(
    !(await getTimeline(a.id, b.id)).events.some((e) => e.novelId === novel.id),
  );
  await execute(
    "novel.chapter.comment",
    { chapterId: chapter.id, comment: "" },
    a,
  );
  assert.equal(
    await db.timelineEvent.count({
      where: { userId: a.id, novelId: novel.id, kind: "COMMENT" },
    }),
    0,
  );
});
test("账号修改密码校验旧密码和确认，成功撤销全部会话及重设令牌", async () => {
  const owner = await db.user.create({
    data: {
      username: "password-owner",
      email: "password@test.invalid",
      passwordHash: await passwordHash("old-password-123"),
      verifiedAt: new Date(),
    },
  });
  const first = await newSession(owner.id),
    second = await newSession(owner.id);
  await db.authToken.create({
    data: {
      hash: hash("reset-before-change"),
      userId: owner.id,
      purpose: "reset",
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  await assert.rejects(
    () =>
      execute(
        "password.change",
        {
          currentPassword: "wrong-password",
          newPassword: "new-password-123",
          confirmPassword: "new-password-123",
        },
        owner,
      ),
    /当前密码/,
  );
  assert.ok(await sessionUser(first.token));
  await assert.rejects(
    () =>
      execute(
        "password.change",
        {
          currentPassword: "old-password-123",
          newPassword: "new-password-123",
          confirmPassword: "different-password",
        },
        owner,
      ),
    /不一致/,
  );
  const result = await execute(
    "password.change",
    {
      currentPassword: "old-password-123",
      newPassword: "new-password-123",
      confirmPassword: "new-password-123",
      userId: b.id,
    },
    owner,
  );
  assert.equal(result.logout, true);
  assert.equal(await sessionUser(first.token), null);
  assert.equal(await sessionUser(second.token), null);
  assert.equal(
    await db.authToken.count({ where: { userId: owner.id, purpose: "reset" } }),
    0,
  );
  const fresh = await db.user.findUniqueOrThrow({ where: { id: owner.id } });
  assert.ok(await checkPassword("new-password-123", fresh.passwordHash));
  assert.ok(!(await checkPassword("old-password-123", fresh.passwordHash)));
});
test("管理员删除单季清理所有用户记录与系列订阅，其他季度保留且后台无法复活", async () => {
  const series = await db.series.create({
    data: { title: "待删系列", normalizedTitle: "待删系列" },
  });
  const first = await db.season.create({
    data: {
      sourceId: "delete-first",
      title: "待删第一季",
      seriesId: series.id,
      episodes: { create: [{ sourceId: "delete-ep", number: 1 }] },
    },
  });
  const other = await db.season.create({
    data: { sourceId: "delete-other", title: "保留季度", seriesId: series.id },
  });
  const ep = await db.episode.findFirstOrThrow({
    where: { seasonId: first.id },
  });
  for (const user of [a, b]) {
    await execute(
      "collection",
      {
        seasonId: first.id,
        status: "DOING",
        rating: 9,
        comment: "删除测试评价",
      },
      user,
    );
    await execute("progress", { episodeId: ep.id, watched: true }, user);
    await execute(
      "review",
      { seasonId: first.id, title: "删除测试长评", body: "正文" },
      user,
    );
    await db.subscription.create({
      data: {
        userId: user.id,
        seriesId: series.id,
        baselineIds: [first.sourceId],
      },
    });
    const notification = await db.notification.create({
      data: {
        userId: user.id,
        seasonId: first.id,
        eventKey: `delete:${user.id}`,
        title: "待删除通知",
      },
    });
    await db.mailJob.create({
      data: {
        dedupeKey: `notification:${notification.id}`,
        to: user.email,
        subject: "待删除通知",
        text: "删除测试",
      },
    });
  }
  await execute("collection", { seasonId: other.id, status: "WISH" }, b);
  await db.catalogJob.create({
    data: { key: "delete-job", kind: "original", sourceId: first.sourceId },
  });
  await assert.rejects(
    () =>
      execute(
        "admin.catalog.delete",
        { kind: "season", id: first.id, confirmation: first.title },
        b,
      ),
    /管理员/,
  );
  await assert.rejects(
    () =>
      execute(
        "admin.catalog.delete",
        { kind: "season", id: first.id, confirmation: "错误名称" },
        admin,
      ),
    /完整条目名称/,
  );
  assert.ok(await db.season.findUnique({ where: { id: first.id } }));
  await execute(
    "admin.catalog.delete",
    { kind: "season", id: first.id, confirmation: first.title },
    admin,
  );
  assert.equal(await db.season.findUnique({ where: { id: first.id } }), null);
  assert.ok(await db.season.findUnique({ where: { id: other.id } }));
  assert.equal(
    await db.subscription.count({ where: { seriesId: series.id } }),
    0,
  );
  assert.equal(await db.progress.count({ where: { episodeId: ep.id } }), 0);
  assert.equal(await db.review.count({ where: { seasonId: first.id } }), 0);
  assert.equal(await db.collection.count({ where: { seasonId: first.id } }), 0);
  assert.equal(
    await db.notification.count({ where: { seasonId: first.id } }),
    0,
  );
  assert.equal(
    await db.timelineEvent.count({ where: { seasonId: first.id } }),
    0,
  );
  assert.equal(await db.mailJob.count({ where: { subject: "待删除通知" } }), 0);
  assert.equal(await db.catalogJob.count({ where: { key: "delete-job" } }), 0);
  await assert.rejects(() => importSeason(first.sourceId), /管理员删除/);
  await assert.rejects(
    () =>
      db.$transaction((tx) =>
        saveDetail(tx, {
          sourceId: first.sourceId,
          title: first.title,
          producer: "测试",
          cover: "",
          episodeCount: 1,
          summary: "",
          metadata: {},
          status: "",
          episodes: [
            { sourceId: "delete-ep", number: 1, title: "", duration: 0 },
          ],
        }),
      ),
    /管理员删除/,
  );
  const alias = await db.series.create({
    data: { title: "别名", normalizedTitle: "别名", mergedIntoId: series.id },
  });
  await db.subscription.create({
    data: { userId: a.id, seriesId: series.id, baselineIds: [] },
  });
  await execute(
    "admin.catalog.delete",
    { kind: "series", id: series.id, confirmation: series.title },
    admin,
  );
  assert.equal(await db.series.findUnique({ where: { id: series.id } }), null);
  assert.equal(await db.series.findUnique({ where: { id: alias.id } }), null);
  assert.equal(await db.season.findUnique({ where: { id: other.id } }), null);
  const block = await db.catalogBlock.findUniqueOrThrow({
    where: { kind_sourceId: { kind: "season", sourceId: first.sourceId } },
  });
  await execute("admin.catalog.unblock", { id: block.id }, admin);
  assert.equal(
    await db.catalogBlock.findUnique({ where: { id: block.id } }),
    null,
  );
});
test("仅管理员可恢复已删除短剧；失败保留屏蔽，重新导入检查续季但不恢复个人记录", async () => {
  available = [
    fixture(51, "恢复验证第51季", "恢复验证制作方"),
    fixture(52, "恢复验证第52季", "恢复验证制作方"),
  ];
  identityFixtures = undefined;
  regressionSearch = false;
  sourceFail = false;
  const original = await importSeason(available[0].series_id, undefined, {
    discover: false,
  });
  await execute(
    "collection",
    { seasonId: original.id, status: "DOING", rating: 9 },
    a,
  );
  await db.subscription.create({
    data: { userId: a.id, seriesId: original.seriesId, baselineIds: [] },
  });
  await execute(
    "admin.catalog.delete",
    { kind: "season", id: original.id, confirmation: original.title },
    admin,
  );
  const block = await db.catalogBlock.findUniqueOrThrow({
    where: { kind_sourceId: { kind: "season", sourceId: original.sourceId } },
  });
  await assert.rejects(
    () => execute("admin.catalog.restore", { id: block.id }, a),
    /管理员/,
  );
  await assert.rejects(
    () =>
      execute(
        "import",
        { sourceId: original.sourceId, restoreBlockId: block.id },
        a,
      ),
    /管理员删除/,
  );
  sourceFail = true;
  try {
    await assert.rejects(
      () => execute("admin.catalog.restore", { id: block.id }, admin),
      /暂不可用/,
    );
    assert.ok(await db.catalogBlock.findUnique({ where: { id: block.id } }));
    assert.equal(
      await db.season.findUnique({ where: { sourceId: original.sourceId } }),
      null,
    );
  } finally {
    sourceFail = false;
  }
  const restored = await execute(
    "import",
    { sourceId: original.sourceId },
    admin,
  );
  const season = await db.season.findUniqueOrThrow({
    where: { sourceId: original.sourceId },
  });
  assert.equal(restored.redirect, `/subject/${season.id}`);
  assert.notEqual(season.id, original.id);
  assert.equal(
    await db.catalogBlock.findUnique({ where: { id: block.id } }),
    null,
  );
  assert.equal(
    await db.collection.count({ where: { seasonId: season.id } }),
    0,
  );
  assert.equal(
    await db.subscription.count({ where: { seriesId: season.seriesId } }),
    0,
  );
  assert.equal(await db.season.findUnique({ where: { sourceId: available[1].series_id } }), null);
  const syncJob = await db.catalogJob.findFirstOrThrow({ where: { kind: "season-sync", sourceId: season.sourceId } });
  await db.catalogJob.update({ where: { id: syncJob.id }, data: { createdAt: new Date(0) } });
  await processCatalogJobs(1);
  const discoveryJob = await db.catalogJob.findFirstOrThrow({ where: { kind: "season-discovery", sourceId: season.sourceId } });
  await db.catalogJob.update({ where: { id: discoveryJob.id }, data: { createdAt: new Date(0) } });
  await processCatalogJobs(1);
  const sequel = await db.season.findUniqueOrThrow({
    where: { sourceId: available[1].series_id },
  });
  assert.equal(sequel.seriesId, season.seriesId);
  assert.equal(
    await db.notification.count({ where: { seasonId: season.id } }),
    0,
  );
});
test("管理员恢复小说重新排队，普通用户及客户端伪造参数不能解除屏蔽", async () => {
  const sourceId = "9999000000000099";
  const block = await db.catalogBlock.create({
    data: { kind: "novel", sourceId, title: "可恢复小说" },
  });
  await assert.rejects(
    () => execute("admin.catalog.restore", { id: block.id }, a),
    /管理员/,
  );
  await assert.rejects(
    () =>
      execute("novel.import", { text: sourceId, restoreBlockId: block.id }, a),
    /管理员删除/,
  );
  const result = await execute(
    "admin.catalog.restore",
    { id: block.id },
    admin,
  );
  const novel = await db.novel.findUniqueOrThrow({ where: { sourceId } });
  assert.equal(result.redirect, `/novel/${novel.id}`);
  assert.equal(
    await db.catalogBlock.findUnique({ where: { id: block.id } }),
    null,
  );
  assert.equal(
    await db.catalogJob.count({
      where: { novelId: novel.id, status: "PENDING" },
    }),
    1,
  );
  assert.equal(
    await db.novelCollection.count({ where: { novelId: novel.id } }),
    0,
  );
});
test("管理员删除小说级联清理阅读记录、改编关系与任务，保留短剧", async () => {
  const novel = await db.novel.create({
    data: {
      sourceId: "9999000000000001",
      title: "待删小说",
      chapters: {
        create: [{ sourceId: "9999000000000002", number: 1, title: "第一章" }],
      },
    },
  });
  const chapter = await db.novelChapter.findFirstOrThrow({
    where: { novelId: novel.id },
  });
  const season = await db.season.findFirstOrThrow();
  await db.adaptation.create({
    data: { novelId: novel.id, sourceId: season.sourceId, seasonId: season.id },
  });
  for (const user of [a, b]) {
    await execute(
      "novel.collection",
      { novelId: novel.id, status: "DOING", rating: 8 },
      user,
    );
    await execute(
      "novel.progress",
      { chapterId: chapter.id, read: true },
      user,
    );
    await execute(
      "novel.review",
      { novelId: novel.id, title: "小说长评", body: "测试正文" },
      user,
    );
  }
  await db.catalogJob.create({
    data: {
      key: "delete-novel-job",
      kind: "novel",
      sourceId: novel.sourceId,
      novelId: novel.id,
    },
  });
  await execute(
    "admin.catalog.edit",
    { kind: "novel", id: novel.id, title: "已修改小说", summary: "新的简介" },
    admin,
  );
  await execute(
    "admin.catalog.delete",
    { kind: "novel", id: novel.id, confirmation: "已修改小说" },
    admin,
  );
  assert.equal(await db.novel.findUnique({ where: { id: novel.id } }), null);
  assert.equal(
    await db.novelChapter.count({ where: { novelId: novel.id } }),
    0,
  );
  assert.equal(
    await db.novelCollection.count({ where: { novelId: novel.id } }),
    0,
  );
  assert.equal(
    await db.novelProgress.count({ where: { chapterId: chapter.id } }),
    0,
  );
  assert.equal(await db.novelReview.count({ where: { novelId: novel.id } }), 0);
  assert.equal(await db.adaptation.count({ where: { novelId: novel.id } }), 0);
  assert.equal(
    await db.timelineEvent.count({ where: { novelId: novel.id } }),
    0,
  );
  assert.equal(await db.catalogJob.count({ where: { novelId: novel.id } }), 0);
  assert.ok(await db.season.findUnique({ where: { id: season.id } }));
  await assert.rejects(() => requestNovel(novel.sourceId), /管理员删除/);
});

test("候选批量拒绝只处理勾选项，批量通过保留失败候选并报告结果", async () => {
  available = [fixture(61, "批量审核第1季"), fixture(62, "批量审核第2季")];
  identityFixtures = undefined;
  regressionSearch = false;
  sourceFail = false;
  const series = await db.series.create({
    data: { title: "批量审核", normalizedTitle: "批量审核" },
  });
  const candidates = await Promise.all(
    [61, 62, 999].map((n, i) =>
      db.seasonCandidate.create({
        data: {
          seriesId: series.id,
          sourceId: `test-season-${n}`,
          title: `批量候选${n}`,
          data: {},
          number: i + 1,
          reason: "测试",
        },
      }),
    ),
  );
  const selected = [
    { id: candidates[0].id, number: 1 },
    { id: candidates[2].id, number: 3 },
  ];
  await assert.rejects(
    () =>
      execute(
        "admin.candidates.bulk",
        { decision: "reject", items: selected },
        a,
      ),
    /管理员/,
  );
  await assert.rejects(() =>
    execute("admin.candidates.bulk", { decision: "reject", items: [] }, admin),
  );
  const approved = await execute(
    "admin.candidates.bulk",
    { decision: "approve", items: JSON.stringify(selected) },
    admin,
  );
  assert.match(approved.message!, /已通过 1 项，失败 1 项/);
  assert.equal(
    (
      await db.seasonCandidate.findUniqueOrThrow({
        where: { id: candidates[0].id },
      })
    ).status,
    "APPROVED",
  );
  assert.equal(
    (
      await db.seasonCandidate.findUniqueOrThrow({
        where: { id: candidates[2].id },
      })
    ).status,
    "PENDING",
  );
  const rejected = await execute(
    "admin.candidates.bulk",
    { decision: "reject", items: [{ id: candidates[2].id, number: 3 }] },
    admin,
  );
  assert.match(rejected.message!, /已拒绝 1 项/);
  assert.equal(
    (
      await db.seasonCandidate.findUniqueOrThrow({
        where: { id: candidates[1].id },
      })
    ).status,
    "PENDING",
  );
  const again = await execute(
    "admin.candidates.bulk",
    { decision: "reject", items: [{ id: candidates[2].id, number: 3 }] },
    admin,
  );
  assert.match(again.message!, /已拒绝 0 项/);
});

test("手动批量关联本地与上游作品，支持交换季号，保留用户记录且冲突/失败不部分提交", async () => {
  available = [fixture(71, "手选作品第3季")];
  const target = await db.series.create({
    data: { title: "手选目标系列", normalizedTitle: "手选目标系列" },
  });
  const old = await db.series.create({
    data: { title: "手选旧系列", normalizedTitle: "手选旧系列" },
  });
  const first = await db.season.create({
    data: {
      seriesId: old.id,
      sourceId: "manual-first",
      title: "手选作品一",
      number: 1,
      episodes: { create: { sourceId: "manual-ep", number: 1 } },
    },
  });
  const second = await db.season.create({
    data: {
      seriesId: old.id,
      sourceId: "manual-second",
      title: "手选作品二",
      number: 2,
    },
  });
  const occupied = await db.season.create({
    data: {
      seriesId: target.id,
      sourceId: "manual-occupied",
      title: "已占季号",
      number: 5,
    },
  });
  const ep = await db.episode.findFirstOrThrow({
    where: { seasonId: first.id },
  });
  await execute(
    "collection",
    { seasonId: first.id, status: "DOING", rating: 8, comment: "保留短评" },
    a,
  );
  await execute("progress", { episodeId: ep.id, watched: true }, a);
  await execute(
    "review",
    { seasonId: first.id, title: "保留长评", body: "正文" },
    a,
  );
  await db.subscription.create({
    data: { userId: a.id, seriesId: old.id, baselineIds: [first.sourceId] },
  });
  const pending = await db.seasonCandidate.create({
    data: {
      seriesId: target.id,
      sourceId: first.sourceId,
      title: first.title,
      data: {},
      reason: "测试",
    },
  });
  const items = [
    { id: first.sourceId, number: 1 },
    { id: second.sourceId, number: 2 },
    { id: available[0].series_id, number: 3 },
  ];
  await assert.rejects(
    () => execute("admin.series.attach", { seriesId: target.id, items }, a),
    /管理员/,
  );
  await assert.rejects(
    () =>
      execute(
        "admin.series.attach",
        { seriesId: target.id, items: [{ id: first.sourceId, number: 5 }] },
        admin,
      ),
    /占用/,
  );
  assert.equal(
    (await db.season.findUniqueOrThrow({ where: { id: first.id } })).seriesId,
    old.id,
  );
  await assert.rejects(
    () =>
      execute(
        "admin.series.attach",
        {
          seriesId: target.id,
          items: [
            { id: first.sourceId, number: 1 },
            { id: second.sourceId, number: 1 },
          ],
        },
        admin,
      ),
    /不能重复/,
  );
  await assert.rejects(
    () =>
      execute(
        "admin.series.attach",
        {
          seriesId: target.id,
          items: [
            { id: first.sourceId, number: 1 },
            { id: "upstream-missing", number: 4 },
          ],
        },
        admin,
      ),
    /暂不可用/,
  );
  assert.equal(
    (await db.season.findUniqueOrThrow({ where: { id: first.id } })).seriesId,
    old.id,
  );
  const blocked = await db.catalogBlock.create({
    data: { kind: "season", sourceId: "manual-blocked", title: "已删作品" },
  });
  await assert.rejects(
    () =>
      execute(
        "admin.series.attach",
        { seriesId: target.id, items: [{ id: blocked.sourceId, number: 4 }] },
        admin,
      ),
    /管理员删除/,
  );
  const result = await execute(
    "admin.series.attach",
    { seriesId: target.id, items: JSON.stringify(items) },
    admin,
  );
  assert.match(result.message!, /已将 3 部作品关联/);
  for (const item of items) {
    const s = await db.season.findUniqueOrThrow({
      where: { sourceId: item.id },
    });
    assert.equal(s.seriesId, target.id);
    assert.equal(s.number, item.number);
  }
  assert.equal(
    await db.episode.count({
      where: { season: { sourceId: available[0].series_id } },
    }),
    3,
  );
  assert.equal(
    (
      await db.collection.findUniqueOrThrow({
        where: { userId_seasonId: { userId: a.id, seasonId: first.id } },
      })
    ).comment,
    "保留短评",
  );
  assert.ok(
    (
      await db.progress.findUniqueOrThrow({
        where: { userId_episodeId: { userId: a.id, episodeId: ep.id } },
      })
    ).watched,
  );
  assert.equal(
    await db.review.count({ where: { seasonId: first.id, userId: a.id } }),
    1,
  );
  assert.equal(
    (await db.series.findUniqueOrThrow({ where: { id: old.id } })).mergedIntoId,
    target.id,
  );
  assert.ok(
    await db.subscription.findUnique({
      where: { userId_seriesId: { userId: a.id, seriesId: target.id } },
    }),
  );
  assert.equal(
    await db.notification.count({
      where: { seasonId: { in: [first.id, second.id] } },
    }),
    0,
  );
  assert.equal(
    (await db.seasonCandidate.findUniqueOrThrow({ where: { id: pending.id } }))
      .status,
    "APPROVED",
  );
  await execute(
    "admin.series.attach",
    {
      seriesId: target.id,
      items: [
        { id: first.sourceId, number: 2 },
        { id: second.sourceId, number: 1 },
      ],
    },
    admin,
  );
  assert.equal(
    (await db.season.findUniqueOrThrow({ where: { id: first.id } })).number,
    2,
  );
  assert.equal(
    (await db.season.findUniqueOrThrow({ where: { id: occupied.id } })).number,
    5,
  );
});

test("排行榜包含零收藏条目，最新/热度/评分及分页只统计公开收藏，小说同样适用", async () => {
  const series = await db.series.create({
    data: { title: "榜单验证", normalizedTitle: "榜单验证" },
  });
  const entries: Season[] = [];
  for (let i = 0; i < 26; i++)
    entries.push(
      await db.season.create({
        data: {
          seriesId: series.id,
          sourceId: `ranking-${i}`,
          title: `榜单验证-${i}`,
          createdAt: new Date(Date.UTC(2025, 0, i + 1)),
        },
      }),
    );
  for (const [userId, rating] of [
    [a.id, 8],
    [b.id, 6],
  ] as const)
    await db.collection.create({
      data: { userId, seasonId: entries[0].id, status: "DONE", rating },
    });
  await db.collection.create({
    data: { userId: a.id, seasonId: entries[1].id, status: "WISH", rating: 9 },
  });
  await db.collection.create({
    data: { userId: admin.id, seasonId: entries[2].id, status: "WISH" },
  });
  for (const userId of [a.id, b.id])
    await db.collection.create({
      data: {
        userId,
        seasonId: entries[2].id,
        status: "DOING",
        private: true,
        rating: 10,
        comment: "绝不出现在榜单的私密短评",
      },
    });
  const latest = await getCatalogue("season", {
    q: "榜单验证-",
    sort: "latest",
    page: 1,
  });
  assert.equal(latest.total, 26);
  assert.equal(latest.rows[0].id, entries[25].id);
  assert.equal(latest.rows[0].heat, 0);
  assert.equal(latest.rows[0].score, null);
  const hot = await getCatalogue("season", {
    q: "榜单验证-",
    sort: "hot",
    page: 1,
  });
  assert.equal(hot.rows[0].id, entries[0].id);
  assert.equal(hot.rows[0].heat, 2);
  assert.equal(hot.rows[0].score, 7);
  const ranked = await getCatalogue("season", {
    q: "榜单验证-",
    sort: "rating",
    page: 1,
  });
  assert.equal(ranked.rows[0].id, entries[1].id);
  assert.equal(ranked.rows[0].rank, 1);
  assert.equal(ranked.rows[0].score, 9);
  const privateStats = ranked.rows.find((r) => r.id === entries[2].id)!;
  assert.equal(privateStats.heat, 1);
  assert.equal(privateStats.votes, 0);
  assert.equal(privateStats.score, null);
  assert.equal(privateStats.status, undefined);
  assert.equal(privateStats.private, false);
  assert.ok(!JSON.stringify(ranked).includes("绝不出现在榜单"));
  const mine = await getCatalogue(
    "season",
    { q: entries[2].title, sort: "rating", page: 1 },
    a.id,
  );
  assert.equal(mine.rows[0].private, true);
  assert.equal(mine.rows[0].status, "DOING");
  assert.equal(mine.rows[0].score, null);
  const page2 = await getCatalogue("season", {
    q: "榜单验证-",
    sort: "rating",
    page: 999,
  });
  assert.equal(page2.page, 2);
  assert.equal(page2.rows.length, 6);
  assert.equal(page2.rows[0].rank, 21);
  assert.ok(!page2.rows.some((r) => ranked.rows.some((p) => p.id === r.id)));
  assert.deepEqual(catalogueOptions({ sort: "invalid", page: "NaN" }), {
    sort: "latest",
    page: 1,
  });
  assert.equal(
    (
      await getCatalogue("season", {
        q: "' OR 1=1 --",
        sort: "latest",
        page: 1,
      })
    ).total,
    0,
  );
  const novels: Novel[] = [];
  for (let i = 0; i < 3; i++)
    novels.push(
      await db.novel.create({
        data: {
          sourceId: `ranking-novel-${i}`,
          title: `小说榜单验证-${i}`,
          author: "榜单测试作者",
          createdAt: new Date(Date.UTC(2025, 1, i + 1)),
        },
      }),
    );
  await db.novelCollection.create({
    data: { userId: a.id, novelId: novels[0].id, status: "DONE", rating: 8 },
  });
  await db.novelCollection.create({
    data: { userId: b.id, novelId: novels[0].id, status: "WISH" },
  });
  await db.novelCollection.create({
    data: {
      userId: a.id,
      novelId: novels[1].id,
      status: "DOING",
      rating: 10,
      private: true,
    },
  });
  const novelHot = await getCatalogue("novel", {
    q: "小说榜单验证-",
    sort: "hot",
    page: 1,
  });
  assert.equal(novelHot.rows[0].id, novels[0].id);
  assert.equal(novelHot.rows[0].heat, 2);
  assert.equal(novelHot.rows[0].score, 8);
  assert.equal(
    (
      await getCatalogue("novel", {
        q: "小说榜单验证-",
        sort: "latest",
        page: 1,
      })
    ).rows[0].id,
    novels[2].id,
  );
  assert.equal(
    (
      await getCatalogue("novel", {
        q: "榜单测试作者",
        sort: "rating",
        page: 1,
      })
    ).total,
    3,
  );
  assert.equal(novelHot.rows.find((r) => r.id === novels[1].id)!.score, null);
});

test("快捷收藏仅更改本人状态，保留评分评价隐私及进度，新建/重复标记不推算进度", async () => {
  const series = await db.series.create({
    data: { title: "快捷验证", normalizedTitle: "快捷验证" },
  });
  const season = await db.season.create({
    data: {
      sourceId: "quick-season",
      seriesId: series.id,
      title: "快捷验证剧",
      episodes: { create: { sourceId: "quick-episode", number: 1 } },
    },
  });
  const ep = await db.episode.findFirstOrThrow({
    where: { seasonId: season.id },
  });
  await execute(
    "collection",
    {
      seasonId: season.id,
      status: "WISH",
      rating: 9,
      comment: "快捷保留短评",
      private: true,
    },
    a,
  );
  await execute("progress", { episodeId: ep.id, watched: true }, a);
  await execute(
    "review",
    { seasonId: season.id, title: "快捷保留长评", body: "正文" },
    a,
  );
  await execute(
    "collection.status",
    {
      seasonId: season.id,
      status: "DOING",
      rating: 1,
      private: false,
      comment: "伪造覆盖",
      userId: b.id,
    },
    a,
  );
  const mine = await db.collection.findUniqueOrThrow({
    where: { userId_seasonId: { userId: a.id, seasonId: season.id } },
  });
  assert.equal(mine.status, "DOING");
  assert.equal(mine.rating, 9);
  assert.equal(mine.comment, "快捷保留短评");
  assert.equal(mine.private, true);
  assert.equal(
    await db.collection.count({ where: { userId: b.id, seasonId: season.id } }),
    0,
  );
  assert.equal(
    (
      await db.progress.findUniqueOrThrow({
        where: { userId_episodeId: { userId: a.id, episodeId: ep.id } },
      })
    ).watched,
    true,
  );
  assert.equal(
    await db.review.count({ where: { userId: a.id, seasonId: season.id } }),
    1,
  );
  assert.equal(
    (
      await db.timelineEvent.findFirstOrThrow({
        where: { userId: a.id, seasonId: season.id },
        orderBy: { createdAt: "desc" },
      })
    ).private,
    true,
  );
  await assert.rejects(
    () =>
      execute(
        "collection.status",
        { seasonId: season.id, status: "DOING" },
        null,
      ),
    /登录/,
  );
  await assert.rejects(() =>
    execute("collection.status", { seasonId: season.id, status: "invalid" }, a),
  );
  await execute(
    "collection.status",
    { seasonId: season.id, status: "DONE" },
    b,
  );
  assert.equal(
    await db.progress.count({
      where: { userId: b.id, episode: { seasonId: season.id } },
    }),
    0,
  );
  const before = await db.timelineEvent.count({
    where: { userId: b.id, seasonId: season.id },
  });
  await execute(
    "collection.status",
    { seasonId: season.id, status: "DONE" },
    b,
  );
  assert.equal(
    await db.timelineEvent.count({
      where: { userId: b.id, seasonId: season.id },
    }),
    before,
  );
  const novel = await db.novel.create({
    data: { sourceId: "quick-novel", title: "快捷验证小说" },
  });
  await execute(
    "novel.collection",
    {
      novelId: novel.id,
      status: "WISH",
      rating: 7,
      private: true,
      comment: "小说私密保留评价",
    },
    a,
  );
  await execute(
    "novel.collection.status",
    { novelId: novel.id, status: "DONE", userId: b.id, private: false },
    a,
  );
  const nc = await db.novelCollection.findUniqueOrThrow({
    where: { userId_novelId: { userId: a.id, novelId: novel.id } },
  });
  assert.equal(nc.status, "DONE");
  assert.equal(nc.rating, 7);
  assert.equal(nc.private, true);
  assert.equal(nc.comment, "小说私密保留评价");
  await execute(
    "novel.collection.status",
    { novelId: novel.id, status: "DOING" },
    b,
  );
  assert.equal(
    (
      await db.novelCollection.findUniqueOrThrow({
        where: { userId_novelId: { userId: b.id, novelId: novel.id } },
      })
    ).private,
    false,
  );
});

test("标签筛选按来源标签精确匹配，计数/分页/排序正确，小说作者检索不能绕过筛选", async () => {
  const series = await db.series.create({
    data: { title: "标签筛选验证", normalizedTitle: "标签筛选验证" },
  });
  const ids: string[] = [];
  for (let i = 0; i < 25; i++)
    ids.push(
      (
        await db.season.create({
          data: {
            seriesId: series.id,
            sourceId: `tag-filter-${i}`,
            title: `标签筛选验证${i}`,
            tags: i === 0 ? ["都市", "甜宠", "都市"] : ["都市"],
            createdAt: new Date(Date.UTC(2025, 0, i + 1)),
          },
        })
      ).id,
    );
  await db.season.create({
    data: {
      seriesId: series.id,
      sourceId: "tag-filter-other",
      title: "别的标签",
      tags: ["古装"],
    },
  });
  const untagged = await db.season.create({
    data: {
      seriesId: series.id,
      sourceId: "tag-filter-empty",
      title: "暂无标签条目",
    },
  });
  await db.collection.create({
    data: { userId: a.id, seasonId: ids[0], rating: 10, private: true },
  });
  await db.collection.create({
    data: { userId: b.id, seasonId: ids[1], rating: 8 },
  });
  const first = await getCatalogue("season", {
    sort: "rating",
    page: 1,
    tag: " 都市 ",
  });
  assert.equal(first.total, 25);
  assert.equal(first.rows[0].id, ids[1]);
  assert.ok(first.rows.every((r) => r.tags.includes("都市")));
  assert.ok(!first.rows.some((r) => r.id === untagged.id));
  const second = await getCatalogue("season", {
    sort: "rating",
    page: 999,
    tag: "都市",
  });
  assert.equal(second.page, 2);
  assert.equal(second.rows.length, 5);
  assert.equal(second.rows[0].rank, 21);
  assert.ok(!second.rows.some((r) => first.rows.some((f) => f.id === r.id)));
  assert.equal(
    (await getCatalogue("season", { sort: "latest", page: 1, tag: "都市" }))
      .rows[0].id,
    ids[24],
  );
  const facets = await getCatalogueTags("season");
  assert.equal(facets.find((t) => t.tag === "都市")!.count, 25);
  assert.equal(
    (await getCatalogue("season", { sort: "hot", page: 1, tag: "甜宠" }))
      .rows[0].heat,
    0,
  );
  assert.equal(
    (await getCatalogue("season", { sort: "hot", page: 1, tag: "甜宠" }))
      .rows[0].score,
    null,
  );
  assert.equal(
    (
      await getCatalogue("season", {
        sort: "rating",
        page: 1,
        tag: "' OR 1=1 --",
      })
    ).total,
    0,
  );
  assert.equal(
    (
      await getCatalogue("season", {
        sort: "rating",
        page: 1,
        tag: "不存在的标签",
      })
    ).total,
    0,
  );
  assert.ok(
    (
      await getCatalogue("season", {
        sort: "latest",
        page: 1,
        q: "暂无标签条目",
      })
    ).rows.some((r) => r.id === untagged.id),
  );
  const novel = await db.novel.create({
    data: {
      sourceId: "tag-novel-one",
      title: "都市小说",
      author: "筛选作者",
      tags: ["都市"],
    },
  });
  await db.novel.create({
    data: {
      sourceId: "tag-novel-two",
      title: "古装小说",
      author: "筛选作者",
      tags: ["古装"],
    },
  });
  const book = await getCatalogue("novel", {
    sort: "rating",
    page: 1,
    q: "筛选作者",
    tag: "都市",
  });
  assert.equal(book.total, 1);
  assert.equal(book.rows[0].id, novel.id);
});

test("短剧和小说同步保存来源标签，来源暂缺标签时保留原分类", async () => {
  const detail = {
    sourceId: "tag-sync-source",
    title: "标签同步",
    producer: "测试制作",
    cover: "",
    episodeCount: 1,
    summary: "",
    metadata: { category: ["都市", "甜宠"], tags: ["独播", "都市"] },
    status: "",
    episodes: [{ sourceId: "tag-sync-ep", number: 1, title: "", duration: 0 }],
  };
  const season = await db.$transaction((tx) => saveDetail(tx, detail));
  assert.deepEqual(season.tags, ["都市", "甜宠", "独播"]);
  const refreshed = await db.$transaction((tx) =>
    saveDetail(tx, { ...detail, metadata: {} }),
  );
  assert.deepEqual(refreshed.tags, season.tags);
  mockFanqie();
  try {
    const source = await novelDetail(novelSource);
    const saved = await saveNovel(source);
    assert.deepEqual(saved.tags, ["现代言情", "甜宠"]);
    const preserved = await saveNovel({ ...source, tags: [] });
    assert.deepEqual(preserved.tags, saved.tags);
  } finally {
    globalThis.fetch = actualFetch;
  }
});

test("标签迁移回填旧短剧分类，并只为真实小说源建立一次元数据补查任务", async () => {
  const migration = await readFile(
    new URL(
      "../../prisma/migrations/20261129000400_catalogue_tags/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );
  await db.$transaction(async (tx) => {
    // Temporary tables shadow public names only on this connection; the
    // production-shaped migration runs without touching real test fixtures.
    await tx.$executeRawUnsafe(
      'CREATE TEMP TABLE "Season" (id TEXT,metadata JSONB) ON COMMIT DROP',
    );
    await tx.$executeRawUnsafe(
      'CREATE TEMP TABLE "Novel" (id TEXT,"sourceId" TEXT) ON COMMIT DROP',
    );
    await tx.$executeRawUnsafe(
      'CREATE TEMP TABLE "CatalogJob" (id TEXT,key TEXT UNIQUE,kind TEXT,"sourceId" TEXT,"novelId" TEXT,"updatedAt" TIMESTAMP) ON COMMIT DROP',
    );
    await tx.$executeRawUnsafe(
      'INSERT INTO pg_temp."Season" VALUES (\'legacy\',\'{"category":["都市","都市","甜宠"],"tags":["爆剧","123"]}\'),(\'empty\',\'{}\')',
    );
    await tx.$executeRawUnsafe(
      "INSERT INTO pg_temp.\"Novel\" VALUES ('real-book','7291819742505995283'),('placeholder','local-test-book')",
    );
    for (const statement of migration
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await tx.$executeRawUnsafe(statement);
    const rows = await tx.$queryRaw<
      { id: string; tags: string[] }[]
    >`SELECT id,tags FROM pg_temp."Season"`;
    assert.deepEqual(
      new Set(rows.find((r) => r.id === "legacy")!.tags),
      new Set(["都市", "甜宠", "爆剧"]),
    );
    assert.deepEqual(rows.find((r) => r.id === "empty")!.tags, []);
    const jobs = await tx.$queryRaw<
      { key: string; novelId: string }[]
    >`SELECT key,"novelId" FROM pg_temp."CatalogJob"`;
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].novelId, "real-book");
    assert.equal(jobs[0].key, "novel:7291819742505995283:real-book:tags-v1");
  });
});

test("自动订阅默认关闭；开启补齐去重、所有收藏入口生效，关闭和手动取消均得到保留", async () => {
  const owner = await db.user.create({
    data: {
      username: "auto-owner",
      email: "auto@test.invalid",
      passwordHash: a.passwordHash,
      verifiedAt: new Date(),
      emailNotifications: false,
    },
  });
  assert.equal(owner.autoSubscribeSeries, false);
  const make = async (name: string) => {
    const series = await db.series.create({
      data: { title: name, normalizedTitle: name },
    });
    const season = await db.season.create({
      data: {
        sourceId: name,
        seriesId: series.id,
        title: name,
        episodes: { create: { sourceId: `${name}-ep`, number: 1 } },
      },
    });
    return { series, season };
  };
  const first = await make("auto-existing"),
    manual = await make("auto-manual");
  const another = await db.season.create({
    data: {
      sourceId: "auto-existing-2",
      seriesId: first.series.id,
      title: "同系列另一季",
      number: 2,
    },
  });
  await execute(
    "collection",
    {
      seasonId: first.season.id,
      status: "DROPPED",
      rating: 7,
      comment: "私密收藏保留",
      private: true,
    },
    owner,
  );
  await execute(
    "collection.status",
    { seasonId: another.id, status: "WISH" },
    owner,
  );
  await execute(
    "collection.status",
    { seasonId: manual.season.id, status: "DONE" },
    owner,
  );
  assert.equal(await db.subscription.count({ where: { userId: owner.id } }), 0);
  await db.subscription.create({
    data: {
      userId: owner.id,
      seriesId: manual.series.id,
      baselineIds: ["manual-baseline"],
    },
  });
  sourceFail = true;
  try {
    await execute(
      "settings.auto-subscribe",
      { autoSubscribeSeries: true, userId: b.id },
      owner,
    );
    assert.equal(
      (await db.user.findUniqueOrThrow({ where: { id: b.id } }))
        .autoSubscribeSeries,
      false,
    );
    assert.equal(
      await db.subscription.count({ where: { userId: owner.id } }),
      2,
    );
    assert.equal(
      (await db.user.findUniqueOrThrow({ where: { id: owner.id } }))
        .emailNotifications,
      false,
    );
    const added = await db.subscription.findUniqueOrThrow({
      where: {
        userId_seriesId: { userId: owner.id, seriesId: first.series.id },
      },
    });
    assert.equal(added.baselineReady, false);
    assert.ok(
      await db.jobRun.findUnique({
        where: { key: `auto-baseline:${added.id}:${first.series.id}` },
      }),
    );
    const kept = await db.subscription.findUniqueOrThrow({
      where: {
        userId_seriesId: { userId: owner.id, seriesId: manual.series.id },
      },
    });
    assert.equal(kept.baselineReady, true);
    assert.deepEqual(kept.baselineIds, ["manual-baseline"]);
    assert.equal(
      (
        await db.collection.findUniqueOrThrow({
          where: {
            userId_seasonId: { userId: owner.id, seasonId: first.season.id },
          },
        })
      ).private,
      true,
    );
    await execute(
      "subscribe",
      { seriesId: first.series.id, enabled: false },
      owner,
    );
    await execute(
      "collection.status",
      { seasonId: first.season.id, status: "DOING" },
      owner,
    );
    await execute(
      "settings.auto-subscribe",
      { autoSubscribeSeries: true },
      owner,
    );
    assert.equal(
      await db.subscription.count({
        where: { userId: owner.id, seriesId: first.series.id },
      }),
      0,
    );
    for (const mode of [
      "collection",
      "collection.status",
      "progress",
      "progress.until",
      "review",
    ]) {
      const target = await make(`auto-new-${mode.replaceAll(".", "-")}`);
      const episode = await db.episode.findFirstOrThrow({
        where: { seasonId: target.season.id },
      });
      await execute(
        mode,
        {
          seasonId: target.season.id,
          status: "DOING",
          episodeId: episode.id,
          watched: true,
          title: "长评",
          body: "测试正文",
        },
        owner,
      );
      assert.equal(
        await db.subscription.count({
          where: { userId: owner.id, seriesId: target.series.id },
        }),
        1,
      );
    }
    const pendingOld = await make("auto-pending-merge"),
      empty = await db.series.create({
        data: {
          title: "自动待初始化迁入",
          normalizedTitle: "自动待初始化迁入",
        },
      });
    await execute(
      "collection.status",
      { seasonId: pendingOld.season.id, status: "WISH" },
      owner,
    );
    await execute(
      "admin.move",
      { seasonId: pendingOld.season.id, seriesId: empty.id, number: 1 },
      admin,
    );
    const transferred = await db.subscription.findUniqueOrThrow({
      where: { userId_seriesId: { userId: owner.id, seriesId: empty.id } },
    });
    assert.equal(transferred.baselineReady, false);
    assert.ok(
      await db.jobRun.findUnique({
        where: { key: `auto-baseline:${transferred.id}:${empty.id}` },
      }),
    );
    await execute(
      "admin.move",
      { seasonId: pendingOld.season.id, seriesId: manual.series.id, number: 2 },
      admin,
    );
    assert.equal(
      (
        await db.subscription.findUniqueOrThrow({
          where: {
            userId_seriesId: { userId: owner.id, seriesId: manual.series.id },
          },
        })
      ).baselineReady,
      true,
    );
    const count = await db.subscription.count({ where: { userId: owner.id } });
    const novel = await db.novel.create({
      data: { sourceId: "auto-scope-novel", title: "小说不按改编剧当季度" },
    });
    await execute(
      "novel.collection.status",
      { novelId: novel.id, status: "DOING" },
      owner,
    );
    assert.equal(
      await db.subscription.count({ where: { userId: owner.id } }),
      count,
    );
    await execute(
      "settings.auto-subscribe",
      { autoSubscribeSeries: false },
      owner,
    );
    assert.equal(
      await db.subscription.count({ where: { userId: owner.id } }),
      count,
    );
    const disabled = await make("auto-disabled");
    await execute(
      "collection.status",
      { seasonId: disabled.season.id, status: "DOING" },
      owner,
    );
    assert.equal(
      await db.subscription.count({
        where: { userId: owner.id, seriesId: disabled.series.id },
      }),
      0,
    );
    await execute(
      "settings.auto-subscribe",
      { autoSubscribeSeries: true },
      owner,
    );
    assert.equal(
      await db.subscription.count({
        where: { userId: owner.id, seriesId: disabled.series.id },
      }),
      1,
    );
    assert.equal(
      await db.subscription.count({
        where: { userId: owner.id, seriesId: first.series.id },
      }),
      1,
    );
    await assert.rejects(
      () =>
        execute("settings.auto-subscribe", { autoSubscribeSeries: true }, null),
      /登录/,
    );
    await execute(
      "settings.auto-subscribe",
      { autoSubscribeSeries: false },
      owner,
    );
  } finally {
    sourceFail = false;
  }
  const race = await db.user.create({
      data: {
        username: "auto-race",
        email: "auto-race@test.invalid",
        passwordHash: a.passwordHash,
      },
    }),
    target = await make("auto-race-target");
  await Promise.all([
    execute("settings.auto-subscribe", { autoSubscribeSeries: true }, race),
    execute(
      "collection.status",
      { seasonId: target.season.id, status: "DOING" },
      race,
    ),
  ]);
  assert.equal(
    await db.subscription.count({
      where: { userId: race.id, seriesId: target.series.id },
    }),
    1,
  );
});

test("自动订阅基线异步持久化，失败重试不补发历史，之后新季只通知一次，取消不复活", async () => {
  available = [
    fixture(81, "自动基线第1季", "自动基线制作"),
    fixture(82, "自动基线第2季", "自动基线制作"),
  ];
  identityFixtures = undefined;
  regressionSearch = false;
  sourceFail = false;
  const owner = await db.user.create({
    data: {
      username: "auto-baseline",
      email: "auto-baseline@test.invalid",
      passwordHash: a.passwordHash,
      verifiedAt: new Date(),
      emailNotifications: false,
    },
  });
  const first = await importSeason(available[0].series_id, undefined, {
    discover: false,
  });
  await execute(
    "settings.auto-subscribe",
    { autoSubscribeSeries: true },
    owner,
  );
  await execute(
    "collection.status",
    { seasonId: first.id, status: "DOING" },
    owner,
  );
  const pending = await db.subscription.findUniqueOrThrow({
    where: { userId_seriesId: { userId: owner.id, seriesId: first.seriesId } },
  });
  const key = `auto-baseline:${pending.id}:${first.seriesId}`;
  const oldSeason = await db.season.create({
    data: {
      seriesId: first.seriesId,
      sourceId: available[1].series_id,
      title: available[1].title,
      producer: "自动基线制作",
      number: 2,
      explicitNumber: true,
    },
  });
  await db.$transaction((tx) =>
    notifyNewSeason(tx, first.seriesId, oldSeason.id),
  );
  assert.equal(await db.notification.count({ where: { userId: owner.id } }), 0);
  sourceFail = true;
  try {
    await tick();
    assert.equal(
      (await db.subscription.findUniqueOrThrow({ where: { id: pending.id } }))
        .baselineReady,
      false,
    );
    assert.ok(
      (await db.jobRun.findUniqueOrThrow({ where: { key } })).attempts >= 1,
    );
  } finally {
    sourceFail = false;
  }
  await db.jobRun.update({
    where: { key },
    data: { availableAt: new Date(0) },
  });
  await tick();
  const ready = await db.subscription.findUniqueOrThrow({
    where: { id: pending.id },
  });
  assert.equal(ready.baselineReady, true);
  assert.ok(ready.baselineIds.includes(oldSeason.sourceId));
  assert.ok((await db.jobRun.findUniqueOrThrow({ where: { key } })).finishedAt);
  assert.equal(await db.notification.count({ where: { userId: owner.id } }), 0);
  available.push(fixture(83, "自动基线第3季", "自动基线制作"));
  await discoverSeries(first.seriesId);
  await discoverSeries(first.seriesId);
  assert.equal(await db.notification.count({ where: { userId: owner.id } }), 1);
  assert.equal(await db.collection.count({ where: { userId: owner.id } }), 1);
  const cancelSeries = await db.series.create({
      data: { title: "取消自动订阅", normalizedTitle: "取消自动订阅" },
    }),
    cancel = await db.season.create({
      data: {
        sourceId: "auto-cancel-source",
        seriesId: cancelSeries.id,
        title: "取消自动订阅",
      },
    });
  await execute(
    "collection.status",
    { seasonId: cancel.id, status: "WISH" },
    owner,
  );
  await execute(
    "subscribe",
    { seriesId: cancelSeries.id, enabled: false },
    owner,
  );
  await tick();
  assert.equal(
    await db.subscription.count({
      where: { userId: owner.id, seriesId: cancelSeries.id },
    }),
    0,
  );
});

test("评价全局私密覆盖新旧短剧/小说评价，关闭恢复逐条设置且不改写数据", async () => {
  const owner = await db.user.create({ data: {
    username: "privacy-owner", email: "privacy-owner@test.invalid",
    passwordHash: a.passwordHash, verifiedAt: new Date(), emailNotifications: false,
  } });
  assert.equal(owner.privateEvaluations, false);
  const series = await db.series.create({ data: { title: "隐私测试", normalizedTitle: "隐私测试" } });
  const seasons = await Promise.all([1, 2, 3].map(n => db.season.create({ data: {
    title: `隐私测试第${n}季`, sourceId: `privacy-season-${n}`, seriesId: series.id, number: n,
  } })));
  const novels = await Promise.all([1, 2].map(n => db.novel.create({ data: {
    title: `隐私测试小说${n}`, sourceId: `privacy-novel-${n}`,
  } })));
  const ep = await db.episode.create({ data: { seasonId: seasons[0].id, sourceId: "privacy-ep", number: 1 } });
  const chapter = await db.novelChapter.create({ data: { novelId: novels[0].id, sourceId: "privacy-chapter", number: 1, title: "隐私测试章节" } });
  for (const [i, season] of seasons.slice(0, 2).entries()) {
    await execute("collection", { seasonId: season.id, status: "DOING", rating: 9 - i, comment: `privacy-short-${i}`, private: i === 1 }, owner);
    await execute("review", { seasonId: season.id, title: `privacy-long-${i}`, body: `privacy-body-${i}` }, owner);
  }
  for (const [i, novel] of novels.entries()) {
    await execute("novel.collection", { novelId: novel.id, status: "DOING", rating: 8 - i, comment: `privacy-novel-short-${i}`, private: i === 1 }, owner);
    await execute("novel.review", { novelId: novel.id, title: `privacy-novel-long-${i}`, body: `privacy-novel-body-${i}` }, owner);
  }
  await execute("progress", { episodeId: ep.id, watched: true }, owner);
  await execute("episode.comment", { episodeId: ep.id, comment: "privacy-episode-comment" }, owner);
  await execute("novel.progress", { chapterId: chapter.id, read: true }, owner);
  await execute("novel.chapter.comment", { chapterId: chapter.id, comment: "privacy-chapter-comment" }, owner);
  await execute("timeline.post", { body: "独立时间胶囊吐槽仍公开" }, owner);
  const snapshot = () => Promise.all([
    db.collection.findMany({ where: { userId: owner.id }, orderBy: { id: "asc" } }),
    db.novelCollection.findMany({ where: { userId: owner.id }, orderBy: { id: "asc" } }),
    db.review.findMany({ where: { userId: owner.id }, orderBy: { id: "asc" } }),
    db.novelReview.findMany({ where: { userId: owner.id }, orderBy: { id: "asc" } }),
    db.progress.findMany({ where: { userId: owner.id } }),
    db.novelProgress.findMany({ where: { userId: owner.id } }),
    db.timelineEvent.findMany({ where: { userId: owner.id }, orderBy: { id: "asc" } }),
  ]);
  const original = await snapshot();
  assert.equal((await publicReviews(seasons[0].id)).length, 1);
  await assert.rejects(() => execute("settings.evaluation-privacy", { privateEvaluations: true }, null), /登录/);
  await execute("settings.evaluation-privacy", { privateEvaluations: true, userId: b.id }, owner);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: b.id } })).privateEvaluations, false);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).emailNotifications, false);
  assert.deepEqual(await snapshot(), original);
  for (const viewer of [undefined, b.id, admin.id]) {
    assert.equal(await evaluationsHidden(owner.id, viewer), true);
    const publicCollection = await visibleCollection(owner.id, seasons[0].id, viewer);
    assert.equal(publicCollection?.rating, null);
    assert.equal(publicCollection?.comment, "");
    assert.equal(publicCollection?.status, "DOING");
    assert.equal(await visibleCollection(owner.id, seasons[1].id, viewer), null);
    assert.equal((await visibleNovelCollection(owner.id, novels[0].id, viewer))?.comment, "");
    assert.equal((await visibleNovelCollection(owner.id, novels[0].id, viewer))?.rating, null);
    assert.equal(await visibleNovelCollection(owner.id, novels[1].id, viewer), null);
    const profile = await getProfileCollections(owner.id, viewer, profileOptions({ status: "ALL", sort: "rating" }));
    assert.equal(profile.total, 1);
    assert.equal(profile.ratingCount, 0);
    assert.equal(profile.averageRating, null);
    assert.equal(profile.sections[0].items[0].rating, null);
    assert.equal(profile.sections[0].items[0].comment, "");
    assert.equal(profile.sections[0].items[0].review, undefined);
    assert.equal(profile.sections[0].items[0].watched, 1);
    const timeline = await getTimeline(owner.id, viewer);
    assert.ok(timeline.events.some(e => e.kind === "POST" && e.body === "独立时间胶囊吐槽仍公开"));
    assert.ok(timeline.events.some(e => e.kind === "COLLECTION"));
    assert.ok(timeline.events.some(e => e.kind === "PROGRESS"));
    assert.ok(!timeline.events.some(e => ["COMMENT", "REVIEW"].includes(e.kind)));
    assert.ok(timeline.events.every(e => !e.seasonId && !e.novelId || e.body === "" && e.rating === null));
    assert.equal((await getTimeline(owner.id, viewer, "reviews")).total, 0);
    assert.equal((await getTimeline(owner.id, viewer, "comments")).total, 1); // independent POST
  }
  assert.equal(await evaluationsHidden(owner.id, owner.id), false);
  assert.equal((await visibleCollection(owner.id, seasons[0].id, owner.id))?.rating, 9);
  assert.equal((await visibleNovelCollection(owner.id, novels[1].id, owner.id))?.rating, 7);
  assert.equal((await getProfileCollections(owner.id, owner.id, profileOptions({ status: "ALL" }))).ratingCount, 2);
  assert.ok((await getTimeline(owner.id, owner.id)).events.some(e => e.kind === "REVIEW"));
  assert.equal((await publicReviews(seasons[0].id)).length, 0);
  assert.equal(await db.collection.count({ where: publicCollectionWhere(seasons[0].id) }), 0);
  assert.equal(await db.progress.count({ where: { episodeId: ep.id, comment: { not: "" }, user: publicEvaluationUser } }), 0);
  assert.equal(await db.novelProgress.count({ where: { chapterId: chapter.id, comment: { not: "" }, user: publicEvaluationUser } }), 0);
  // New evaluations and edits while enabled inherit the override without changing their own privacy.
  await execute("collection", { seasonId: seasons[2].id, status: "DONE", rating: 1, comment: "privacy-new-review", private: false }, owner);
  await execute("novel.collection", { novelId: novels[0].id, status: "DONE", rating: 6, comment: "privacy-edited-review", private: false }, owner);
  assert.equal((await visibleCollection(owner.id, seasons[2].id, b.id))?.comment, "");
  const hiddenSorted = await getProfileCollections(owner.id, b.id, profileOptions({ status: "ALL", sort: "rating" }));
  const recentSorted = await getProfileCollections(owner.id, b.id, profileOptions({ status: "ALL", sort: "updated" }));
  assert.deepEqual(hiddenSorted.sections[0].items.map(c => c.seasonId), recentSorted.sections[0].items.map(c => c.seasonId));
  assert.equal(hiddenSorted.sections[0].items[0].seasonId, seasons[2].id);
  const updated = await snapshot();
  await execute("settings.evaluation-privacy", { privateEvaluations: false }, owner);
  assert.deepEqual(await snapshot(), updated);
  assert.equal((await visibleCollection(owner.id, seasons[0].id, b.id))?.rating, 9);
  assert.equal((await visibleCollection(owner.id, seasons[2].id))?.comment, "privacy-new-review");
  assert.equal((await visibleNovelCollection(owner.id, novels[0].id, b.id))?.rating, 6);
  assert.equal(await visibleCollection(owner.id, seasons[1].id), null);
  assert.equal(await visibleNovelCollection(owner.id, novels[1].id, admin.id), null);
  assert.equal((await publicReviews(seasons[0].id)).length, 1);
  assert.equal((await publicReviews(seasons[1].id)).length, 0);
  assert.ok((await getTimeline(owner.id, b.id)).events.some(e => e.body === "privacy-episode-comment"));
  assert.ok((await getTimeline(owner.id, b.id)).events.some(e => e.body === "privacy-chapter-comment"));
});

test("排行榜全局私密评分不计分票但保留公开收藏热度，恢复后统计还原", async () => {
  const owner = await db.user.findUniqueOrThrow({ where: { username: "privacy-owner" } });
  for (const type of ["season", "novel"] as const) {
    const q = type === "season" ? "隐私测试第1季" : "隐私测试小说1";
    const before = await getCatalogue(type, { sort: "rating", page: 1, q });
    assert.equal(before.rows.length, 1);
    assert.equal(before.rows[0].votes, 1);
    assert.equal(before.rows[0].heat, 1);
    await execute("settings.evaluation-privacy", { privateEvaluations: true }, owner);
    const hidden = await getCatalogue(type, { sort: "rating", page: 1, q });
    assert.equal(hidden.rows[0].score, null);
    assert.equal(hidden.rows[0].votes, 0);
    assert.equal(hidden.rows[0].heat, 1);
    await execute("settings.evaluation-privacy", { privateEvaluations: false }, owner);
    const restored = await getCatalogue(type, { sort: "rating", page: 1, q });
    assert.equal(restored.rows[0].score, before.rows[0].score);
    assert.equal(restored.rows[0].votes, before.rows[0].votes);
    assert.equal(restored.rows[0].heat, before.rows[0].heat);
  }
});


test("先收录裸数字第三季时审核归属使用正篇系列名；旧名称与推断季号修复保留个人记录", async () => {
  identityFixtures = undefined;
  regressionSearch = false;
  available = [fixture(9001, "命名回归3", "命名制作"), fixture(9002, "命名回归2", "命名制作"), fixture(9003, "命名回归", "命名制作")];
  const third = await importSeason("test-season-9001", undefined, { discover: false });
  assert.equal(third.number, 3);
  assert.equal((await db.series.findUniqueOrThrow({ where: { id: third.seriesId } })).title, "命名回归");
  await db.series.update({ where: { id: third.seriesId }, data: { title: "命名回归3", normalizedTitle: "命名回归3" } });
  await db.season.update({ where: { id: third.id }, data: { number: 1, explicitNumber: false } });
  const collection = await db.collection.create({ data: { userId: b.id, seasonId: third.id, status: "DONE", rating: 8 } });
  const subscription = await db.subscription.create({ data: { userId: b.id, seriesId: third.seriesId, baselineIds: available.map(s => s.series_id) } });
  const notices = await db.notification.count({ where: { userId: b.id } });
  await repairSeriesNames();
  await repairSeriesNames();
  assert.equal((await db.series.findUniqueOrThrow({ where: { id: third.seriesId } })).title, "命名回归");
  assert.equal((await db.season.findUniqueOrThrow({ where: { id: third.id } })).number, 3);
  assert.deepEqual(await db.collection.findUniqueOrThrow({ where: { id: collection.id } }), collection);
  assert.deepEqual(await db.subscription.findUniqueOrThrow({ where: { id: subscription.id } }), subscription);
  await discoverSeries(third.seriesId);
  const candidates = await db.seasonCandidate.findMany({ where: { seriesId: third.seriesId, status: "PENDING" } });
  assert.deepEqual(candidates.map(c => c.number).sort(), [1, 2]);
  const root = candidates.find(c => c.sourceId === "test-season-9003")!;
  await approveCandidate(root.id, 1);
  const series = await db.series.findUniqueOrThrow({ where: { id: third.seriesId }, include: { seasons: true } });
  assert.equal(series.title, "命名回归");
  assert.equal(series.seasons.length, 2);
  assert.equal(await db.notification.count({ where: { userId: b.id } }), notices);
  // Deliberate admin numbering is never changed by title inference.
  await db.season.update({ where: { id: third.id }, data: { number: 7, explicitNumber: true } });
  await repairSeriesNames();
  assert.equal((await db.season.findUniqueOrThrow({ where: { id: third.id } })).number, 7);
});


test("点击收录只等待完整分集，补全及季度发现持久化到后台；重复点击无上游等待", async () => {
  identityFixtures = undefined;
  regressionSearch = false;
  sourceFail = false;
  available = [fixture(10001, "快速收录第一季", "快测制作"), fixture(10002, "快速收录第二季", "快测制作")];
  sourceCalls.length = 0;
  const start = performance.now();
  const result = await execute("import", { sourceId: "test-season-10001", query: "快速收录" }, admin);
  console.log(`快速收录 fixture 前台耗时 ${Math.round(performance.now() - start)}ms`);
  assert.match(result.redirect!, /^\/subject\//);
  assert.equal(sourceCalls.filter(p => p === "/episodes").length, 1);
  assert.ok(!sourceCalls.some(p => ["/search", "/seasons", "/season-identity"].includes(p)));
  const season = await db.season.findUniqueOrThrow({ where: { sourceId: "test-season-10001" } });
  assert.equal(await db.episode.count({ where: { seasonId: season.id } }), 3);
  const sync = await db.catalogJob.findFirstOrThrow({ where: { kind: "season-sync", sourceId: season.sourceId } });
  assert.equal(sync.status, "PENDING");
  await execute("collection", { seasonId: season.id, status: "DOING", private: true, rating: 8, comment: "保留追剧记录" }, admin);
  const collection = await db.collection.findUniqueOrThrow({ where: { userId_seasonId: { userId: admin.id, seasonId: season.id } } });
  sourceFail = true;
  sourceCalls.length = 0;
  await execute("import", { sourceId: season.sourceId }, admin);
  assert.equal(sourceCalls.length, 0);
  assert.equal(await db.catalogJob.count({ where: { kind: "season-sync", sourceId: season.sourceId } }), 1);
  await db.catalogJob.update({ where: { id: sync.id }, data: { createdAt: new Date(0) } });
  try {
    await processCatalogJobs(1);
    const failed = await db.catalogJob.findUniqueOrThrow({ where: { id: sync.id } });
    assert.equal(failed.status, "PENDING");
    assert.equal(failed.attempts, 1);
    assert.ok(failed.error);
    assert.equal(await db.episode.count({ where: { seasonId: season.id } }), 3);
  } finally { sourceFail = false; }
  await db.catalogJob.update({ where: { id: sync.id }, data: { availableAt: new Date(0) } });
  await processCatalogJobs(1);
  assert.equal((await db.catalogJob.findUniqueOrThrow({ where: { id: sync.id } })).status, "DONE");
  const discovery = await db.catalogJob.findFirstOrThrow({ where: { kind: "season-discovery", sourceId: season.sourceId } });
  await db.catalogJob.update({ where: { id: discovery.id }, data: { createdAt: new Date(0) } });
  await processCatalogJobs(1);
  assert.equal((await db.catalogJob.findUniqueOrThrow({ where: { id: discovery.id } })).status, "DONE");
  assert.equal((await db.season.findUniqueOrThrow({ where: { sourceId: "test-season-10002" } })).seriesId, season.seriesId);
  assert.equal(await db.subscription.count({ where: { seriesId: season.seriesId } }), 0);
  assert.deepEqual(await db.collection.findUniqueOrThrow({ where: { id: collection.id } }), collection);
  assert.equal((await db.season.findUniqueOrThrow({ where: { id: season.id } })).syncError, null);
  // Finished jobs can be requested again, and deletion removes the pending work.
  await execute("import", { sourceId: season.sourceId }, admin);
  assert.equal((await db.catalogJob.findUniqueOrThrow({ where: { id: sync.id } })).status, "PENDING");
  await execute("admin.catalog.delete", { kind: "season", id: season.id, confirmation: season.title }, admin);
  assert.equal(await db.catalogJob.count({ where: { sourceId: season.sourceId, kind: { in: ["season-sync", "season-discovery"] } } }), 0);
  await assert.rejects(() => execute("import", { sourceId: season.sourceId }, b), /管理员删除/);
});


test("红果片单批量收录在后台完成季度身份补全和后续季度自动关联", async () => {
  const account = await import("../../src/lib/hongguo-account");
  const { encryptAccount } = await import(
    "../../src/lib/hongguo-account-rules"
  );
  const { detailSource } = await import("../../src/lib/upstream");
  const feature = process.env.HONGGUO_ACCOUNT_ENABLED,
    key = process.env.HONGGUO_ACCOUNT_KEY;
  const beforeAvailable = available;
  const ids = ["9912048800000000011", "9912048800000000012"];
  identityFixtures = undefined;
  regressionSearch = false;
  sourceFail = false;
  available = [
    {
      ...fixture(10111, "片单续季验证第一季", "片单验证制作"),
      series_id: ids[0],
    },
    {
      ...fixture(10112, "片单续季验证第二季", "片单验证制作"),
      series_id: ids[1],
    },
  ];
  process.env.HONGGUO_ACCOUNT_ENABLED = "true";
  process.env.HONGGUO_ACCOUNT_KEY = "ab".repeat(32);
  const binding = await db.hongguoBinding.create({
    data: {
      userId: b.id,
      uid: "batch-followup-fixture",
      name: "片单测试",
      credentials: encryptAccount({ cookies: [], token: "fixture" }, b.id),
    },
  });
  try {
    const member = await db.hongguoMember.create({
      data: {
        bindingId: binding.id,
        category: "favorite",
        sourceId: ids[0],
        title: available[0].title,
      },
    });
    const { jobId } = await account.requestHongguoImport(b.id, [member.id]);
    const adapter: import("../../src/lib/hongguo-account").AccountAdapter = {
      createQr: async () => {
        throw Error("unused");
      },
      pollQr: async () => {
        throw Error("unused");
      },
      verify: async () => {
        throw Error("unused");
      },
      page: async () => {
        throw Error("unused");
      },
      detail: detailSource,
      pace: async (_uid, fn) => fn(),
    };
    sourceCalls.length = 0;
    await account.processHongguoJobs(adapter);
    const root = await db.season.findUniqueOrThrow({
      where: { sourceId: ids[0] },
    });
    assert.equal(await db.episode.count({ where: { seasonId: root.id } }), 3);
    assert.equal(
      (await db.hongguoImportItem.findFirstOrThrow({ where: { jobId } }))
        .status,
      "DONE",
    );
    assert.equal(sourceCalls.filter((p) => p === "/episodes").length, 1);
    assert.ok(
      !sourceCalls.some((p) =>
        ["/search", "/seasons", "/season-identity"].includes(p),
      ),
    );
    const sync = await db.catalogJob.findFirstOrThrow({
      where: { sourceId: ids[0], kind: "season-sync" },
    });
    await db.catalogJob.update({
      where: { id: sync.id },
      data: { createdAt: new Date(0), availableAt: new Date(0) },
    });
    await processCatalogJobs(1);
    assert.equal(
      (await db.catalogJob.findUniqueOrThrow({ where: { id: sync.id } }))
        .status,
      "DONE",
    );
    assert.ok(sourceCalls.includes("/season-identity"));
    const discovery = await db.catalogJob.findFirstOrThrow({
      where: { sourceId: ids[0], kind: "season-discovery" },
    });
    await db.catalogJob.update({
      where: { id: discovery.id },
      data: { createdAt: new Date(0), availableAt: new Date(0) },
    });
    await processCatalogJobs(1);
    assert.equal(
      (await db.catalogJob.findUniqueOrThrow({ where: { id: discovery.id } }))
        .status,
      "DONE",
    );
    const sequel = await db.season.findUniqueOrThrow({
      where: { sourceId: ids[1] },
    });
    assert.equal(sequel.seriesId, root.seriesId);
    assert.equal(
      await db.collection.count({
        where: { seasonId: { in: [root.id, sequel.id] } },
      }),
      0,
    );
    assert.equal(
      await db.subscription.count({ where: { seriesId: root.seriesId } }),
      0,
    );
  } finally {
    available = beforeAvailable;
    await db.hongguoBinding.delete({ where: { id: binding.id } });
    const saved = await db.season.findMany({
      where: { sourceId: { in: ids } },
      select: { seriesId: true },
    });
    await db.season.deleteMany({ where: { sourceId: { in: ids } } });
    await db.series.deleteMany({
      where: {
        id: { in: saved.map((s) => s.seriesId) },
        seasons: { none: {} },
      },
    });
    await db.catalogJob.deleteMany({ where: { sourceId: { in: ids } } });
    if (feature === undefined) delete process.env.HONGGUO_ACCOUNT_ENABLED;
    else process.env.HONGGUO_ACCOUNT_ENABLED = feature;
    if (key === undefined) delete process.env.HONGGUO_ACCOUNT_KEY;
    else process.env.HONGGUO_ACCOUNT_KEY = key;
  }
});

test("下架/空响应保留元数据、来源、分集和所有个人记录，封面离线上游仍可读取", async () => {
  identityFixtures = undefined; regressionSearch = false; sourceFail = false;
  available = [fixture(11001, "下架保留验证第一季", "归档制作")];
  const initial = await importSeason("test-season-11001", undefined, { discover: false });
  const episodes = await db.episode.findMany({ where: { seasonId: initial.id }, orderBy: { number: "asc" } });
  const url = "https://cover.example.invalid/archived.png";
  await db.$transaction(tx => saveDetail(tx, {
    sourceId: initial.sourceId, title: initial.title, summary: "完整简介", cover: url,
    producer: "归档制作", episodeCount: 3, status: "已完结",
    metadata: { category: ["都市"], identity: { albumId: "retained-album", index: 1 }, source: { provider: "红果", original: "来源原文" } },
    episodes: episodes.map(e => ({ sourceId: e.sourceId, number: e.number, title: e.title, duration: e.duration })),
  }, initial.seriesId));
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZsWQAAAAASUVORK5CYII=", "base64");
  await archiveCover(coverKey(url), async () => png);
  await execute("collection", { seasonId: initial.id, status: "DOING", rating: 9, comment: "我的私密评价", private: true }, a);
  await execute("progress", { episodeId: episodes[0].id, watched: true }, a);
  await execute("episode.comment", { episodeId: episodes[0].id, comment: "我的单集吐槽" }, a);
  await execute("review", { seasonId: initial.id, title: "我的长评", body: "完整正文" }, a);
  await db.subscription.create({ data: { userId: a.id, seriesId: initial.seriesId, baselineIds: [initial.sourceId] } });
  const personal = () => Promise.all([
    db.collection.findMany({ where: { seasonId: initial.id } }),
    db.progress.findMany({ where: { episode: { seasonId: initial.id } } }),
    db.review.findMany({ where: { seasonId: initial.id } }),
    db.subscription.findMany({ where: { seriesId: initial.seriesId } }),
    db.timelineEvent.findMany({ where: { seasonId: initial.id }, orderBy: { id: "asc" } }),
  ]);
  const before = await personal();
  await db.$transaction(tx => saveDetail(tx, {
    sourceId: initial.sourceId, title: initial.title, summary: "", cover: "", producer: "", episodeCount: 1, status: "",
    metadata: { category: [], identity: null, source: { original: "" } },
    episodes: [{ sourceId: episodes[0].sourceId, number: 1, title: "", duration: 0 }],
  }, initial.seriesId));
  const kept = await db.season.findUniqueOrThrow({ where: { id: initial.id } });
  assert.equal(kept.cover, url); assert.equal(kept.summary, "完整简介"); assert.equal(kept.episodeCount, 3); assert.equal(kept.sourceStatus, "已完结");
  assert.deepEqual(kept.tags, ["都市"]);
  assert.equal((kept.metadata as any).identity.albumId, "retained-album");
  assert.equal((kept.metadata as any).source.original, "来源原文");
  assert.deepEqual(await db.episode.findMany({ where: { seasonId: initial.id }, orderBy: { number: "asc" } }), episodes);
  Object.assign(available[0], { status: "已下架" });
  await assert.rejects(() => importSeason(initial.sourceId), /已保留本地资料/);
  assert.deepEqual(await personal(), before);
  sourceFail = true;
  try { await assert.rejects(() => importSeason(initial.sourceId), /暂不可用/); }
  finally { sourceFail = false; }
  assert.deepEqual(await personal(), before);
  assert.equal((await db.season.findUniqueOrThrow({ where: { id: initial.id } })).sourceId, initial.sourceId);
  const cached = await archiveCover(coverKey(url), async () => { throw new Error("上游已下架"); });
  assert.deepEqual(Buffer.from(cached.bytes!), png);
  const response = await readCover(new Request("http://test"), { params: Promise.resolve({ id: coverKey(url) }) });
  assert.equal(response.status, 200); assert.equal(response.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  // Independent image rows survive even explicit deletion of the source entry.
  await execute("admin.catalog.delete", { kind: "season", id: initial.id, confirmation: initial.title }, admin);
  assert.ok((await db.coverAsset.findUniqueOrThrow({ where: { id: coverKey(url) } })).bytes);
});

test("旧封面批量补存幂等，图片错误不写缓存，已归档封面不被新失效地址替换", async () => {
  const season = await db.season.create({ data: { sourceId: "archive-old", title: "旧封面", series: { create: { title: "旧封面", normalizedTitle: "旧封面" } }, cover: "https://cover.example.invalid/old.png" } });
  await scheduleCoverArchives(); await scheduleCoverArchives();
  const id = coverKey(season.cover);
  assert.equal(await db.catalogJob.count({ where: { key: `cover:${id}` } }), 1);
  await assert.rejects(() => archiveCover(id, async () => Buffer.from("<html>作品已下架</html>")), /图片格式/);
  assert.equal((await db.coverAsset.findUniqueOrThrow({ where: { id } })).bytes, null);
  await archiveCover(id, async () => Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZsWQAAAAASUVORK5CYII=", "base64"));
  await db.$transaction(tx => saveDetail(tx, { sourceId: season.sourceId, title: season.title, cover: "https://cover.example.invalid/replaced.png", summary: "", producer: "", episodeCount: 0, episodes: [], status: "", metadata: {} }, season.seriesId));
  assert.equal((await db.season.findUniqueOrThrow({ where: { id: season.id } })).cover, season.cover);
});

test("旧 HEIC 失败任务只补试一次，转换后封面接口返回永久缓存 JPEG", async () => {
  const url = "https://cover.example.invalid/format-repair.heic",
    id = coverKey(url);
  await db.season.create({
    data: {
      sourceId: "archive-heic-repair",
      title: "HEIC 补存",
      cover: url,
      series: { create: { title: "HEIC 补存", normalizedTitle: "HEIC 补存" } },
    },
  });
  await db.$transaction((tx) => queueCover(tx, url));
  await db.catalogJob.update({
    where: { key: `cover:${id}` },
    data: { status: "FAILED", attempts: 3, error: "封面不是支持的图片格式" },
  });
  await scheduleCoverArchives();
  await scheduleCoverArchives();
  const key = `cover-format-v2:${id}`;
  assert.equal(await db.catalogJob.count({ where: { key } }), 1);
  // Even a failed repair must not create an endless cycle of new jobs.
  await db.catalogJob.update({
    where: { key },
    data: { status: "FAILED", attempts: 3 },
  });
  await scheduleCoverArchives();
  assert.equal(await db.catalogJob.count({ where: { sourceId: id } }), 2);
  const heic = await readFile(
    new URL("../fixtures/cover.heic", import.meta.url),
  );
  const asset = await archiveCover(id, async () => heic);
  assert.equal(asset.mime, "image/jpeg");
  const response = await readCover(new Request("http://test"), {
    params: Promise.resolve({ id }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.match(response.headers.get("cache-control")!, /immutable/);
  assert.deepEqual(
    Buffer.from(await response.arrayBuffer()),
    Buffer.from(asset.bytes!),
  );
  await archiveCover(id, async () => {
    throw new Error("expired");
  });
});

test("失效签名只按同一来源 ID 更新封面，不使用同名作品，不因限流重试搜索", async () => {
  const url = "https://cover.example.invalid/expired.heic",
    fresh = "https://cover.example.invalid/fresh.jpg",
    sourceId = "9912167247230078014";
  await db.season.create({
    data: {
      sourceId,
      title: "同名作品",
      cover: url,
      series: { create: { title: "签名更新", normalizedTitle: "签名更新" } },
    },
  });
  const expired = new Error("封面下载失败 HTTP 403"),
    requests: string[] = [];
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZsWQAAAAASUVORK5CYII=",
    "base64",
  );
  const load = async (u: string) => {
    requests.push(u);
    if (u === url) throw expired;
    return png;
  };
  const match = {
    sourceId,
    title: "同名作品",
    cover: fresh,
    episodeCount: 1,
    summary: "",
    producer: "",
  };
  const search = async () => ({
    items: [
      {
        ...match,
        sourceId: "9912167247230078015",
        cover: "https://cover.example.invalid/wrong.jpg",
      },
      match,
    ],
    hasMore: false,
    nextOffset: 10,
  });
  assert.deepEqual(await loadCoverImage(url, load, search), png);
  assert.deepEqual(requests, [url, fresh]);
  requests.length = 0;
  await assert.rejects(
    () =>
      loadCoverImage(url, load, async () => ({
        items: [{ ...match, sourceId: "9912167247230078015" }],
        hasMore: false,
        nextOffset: 10,
      })),
    expired,
  );
  assert.deepEqual(requests, [url]);
  await assert.rejects(
    () =>
      loadCoverImage(
        url,
        async () => {
          throw new Error("封面下载失败 HTTP 429");
        },
        async () => {
          assert.fail("限流不能触发搜索");
        },
      ),
    /429/,
  );
});

test("本地季度扫描、关联、撤销只读本地图片并保留个人记录", async () => {
  const { scanQuarterRepairs, applyQuarterRepair, undoQuarterRepair, ignoreQuarterRepair } = await import("../../src/lib/quarter-repair");
  const { proposedNumber } = await import("../../src/lib/quarter-repair-rules");
  const title = "本地补救无上游测试";
  const one = await db.series.create({data:{title,normalizedTitle:title,producer:"本地制作"}});
  const two = await db.series.create({data:{title,normalizedTitle:title,producer:"本地制作"}});
  const s1 = await db.season.create({data:{sourceId:"local-repair-one",title,producer:"本地制作",seriesId:one.id}});
  const s2 = await db.season.create({data:{sourceId:"local-repair-two",title:`${title}第二季`,producer:"本地制作",seriesId:two.id}});
  const ep = await db.episode.create({data:{seasonId:s2.id,sourceId:"local-repair-ep",number:1}});
  const progress = await db.progress.create({data:{userId:a.id,episodeId:ep.id,watched:true}});
  const collection = await db.collection.create({data:{userId:a.id,seasonId:s2.id,rating:8,comment:"保留"}});
  await db.subscription.create({data:{userId:a.id,seriesId:two.id,baselineIds:[s2.sourceId]}});
  const beforeNotices = await db.notification.count();
  const calls = sourceCalls.length;
  await scanQuarterRepairs();
  const repair = await db.quarterRepair.findFirstOrThrow({where:{seriesIds:{has:one.id},status:"PENDING"}});
  assert.equal(repair.level,"HIGH");
  const e=repair.evidence as unknown as import("../../src/lib/quarter-repair-rules").RepairEvidence;
  const repairItems=e.series.flatMap(s=>s.seasons).map(s=>({id:s.id,number:proposedNumber(s)}));
  const concurrent=await Promise.allSettled([applyQuarterRepair(admin.id,repair.id,one.id,repairItems),applyQuarterRepair(admin.id,repair.id,one.id,repairItems)]);
  assert.equal(concurrent.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(concurrent.filter(r=>r.status==="rejected").length,1);
  assert.equal((await db.season.findUniqueOrThrow({where:{id:s2.id}})).seriesId,one.id);
  assert.equal((await db.series.findUniqueOrThrow({where:{id:two.id}})).mergedIntoId,one.id);
  assert.ok((await db.subscription.findUniqueOrThrow({where:{userId_seriesId:{userId:a.id,seriesId:one.id}}})).baselineIds.includes(s1.sourceId));
  assert.equal((await db.collection.findUniqueOrThrow({where:{id:collection.id}})).rating,8);
  assert.ok(await db.progress.findUnique({where:{id:progress.id}}));
  assert.equal(await db.notification.count(),beforeNotices);
  assert.equal(sourceCalls.length,calls);
  await assert.rejects(()=>applyQuarterRepair(admin.id,repair.id,one.id,[{id:s2.id,number:2}]),/已处理/);
  const log=await db.quarterRepairLog.findFirstOrThrow({where:{repairId:repair.id}});
  await undoQuarterRepair(admin.id,log.id);
  assert.equal((await db.season.findUniqueOrThrow({where:{id:s2.id}})).seriesId,two.id);
  assert.equal((await db.series.findUniqueOrThrow({where:{id:two.id}})).mergedIntoId,null);
  assert.ok(await db.subscription.findUnique({where:{userId_seriesId:{userId:a.id,seriesId:two.id}}}));
  assert.equal(sourceCalls.length,calls);
  await scanQuarterRepairs();
  await ignoreQuarterRepair(repair.id);
  await scanQuarterRepairs();
  assert.equal((await db.quarterRepair.findUniqueOrThrow({where:{id:repair.id}})).status,"IGNORED");
  const key=coverKey("https://example.invalid/local-only.jpg");
  await db.coverAsset.create({data:{id:key,sourceUrl:"https://example.invalid/local-only.jpg"}});
  const res=await readCover(new Request(`http://test/api/covers/${key}?local=1`),{params:Promise.resolve({id:key})});
  assert.equal(res.status,404); assert.equal(res.headers.get("location"),null);
  await db.series.deleteMany({where:{id:{in:[one.id,two.id]}}});
});

test("本地季度建议过期、撤销数据变化和非管理员操作受到保护", async () => {
  const {scanQuarterRepairs,applyQuarterRepair,undoQuarterRepair}=await import("../../src/lib/quarter-repair");
  const title="修复过期保护测试";
  const x=await db.series.create({data:{title,normalizedTitle:title,producer:"甲"}}), y=await db.series.create({data:{title,normalizedTitle:title,producer:"甲"}});
  await db.season.create({data:{sourceId:"repair-stale-one",title,producer:"甲",seriesId:x.id}});
  const s=await db.season.create({data:{sourceId:"repair-stale-two",title:`${title}第二季`,producer:"甲",seriesId:y.id}});
  await scanQuarterRepairs();
  const r=await db.quarterRepair.findFirstOrThrow({where:{seriesIds:{has:x.id},status:"PENDING"}});
  await db.season.update({where:{id:s.id},data:{producer:"乙"}});
  await assert.rejects(()=>applyQuarterRepair(admin.id,r.id,x.id,[{id:s.id,number:2}]),/变化/);
  await db.season.update({where:{id:s.id},data:{producer:"甲"}});
  await applyQuarterRepair(admin.id,r.id,x.id,[{id:s.id,number:2}]);
  const log=await db.quarterRepairLog.findFirstOrThrow({where:{repairId:r.id}});
  await db.season.update({where:{id:s.id},data:{number:3}});
  await assert.rejects(()=>undoQuarterRepair(admin.id,log.id),/无法安全撤销/);
  await assert.rejects(()=>execute("admin.quarter.control",{paused:"false"},a),/管理员/);
  await db.series.deleteMany({where:{id:{in:[x.id,y.id]}}});
});

test("季度开关默认暂停，暂停不消耗重试，手动查询不受影响且其他队列继续", async () => {
  const {quarterControl,setQuarterPaused,withQuarterTask,quarterRequestCheckpoint,QuarterPausedError,quarterTaskState}=await import("../../src/lib/quarter-control");
  await db.quarterControl.deleteMany();
  assert.equal((await quarterControl()).paused,true);
  await db.catalogJob.deleteMany();
  const pending=await db.catalogJob.create({data:{key:"pause-quarter-fixture",kind:"season-sync",sourceId:"pause-fixture"}});
  await processCatalogJobs(2);
  assert.equal((await db.catalogJob.findUniqueOrThrow({where:{id:pending.id}})).attempts,0);
  const other=await db.catalogJob.create({data:{key:"other-queue-fixture",kind:"unknown-test",sourceId:"other"}});
  await processCatalogJobs(2);
  assert.notEqual((await db.catalogJob.findUniqueOrThrow({where:{id:other.id}})).attempts,0);
  await quarterRequestCheckpoint("手动查询");
  await setQuarterPaused(false);
  const running=await db.catalogJob.create({data:{key:"pause-mid-fixture",kind:"season-sync",sourceId:"pause-mid",status:"RUNNING:fixture"}});
  await assert.rejects(()=>withQuarterTask({queue:"catalog",id:running.id,token:"RUNNING:fixture"},async()=>{await quarterRequestCheckpoint("第一次请求");await setQuarterPaused(true);await quarterRequestCheckpoint("下一次请求");}),QuarterPausedError);
  const state=await quarterTaskState(); assert.equal(state.paused,true);
  assert.ok(state.groups.find(g=>g.kind==="season-sync"));
  await db.catalogJob.deleteMany({where:{id:{in:[pending.id,other.id,running.id]}}});
  await setQuarterPaused(false);
});

test("后台资料请求结束后暂停，不再查询身份；继续后衔接续季发现", async () => {
  const {setQuarterPaused}=await import("../../src/lib/quarter-control");
  const before=available, fetchBefore=globalThis.fetch;
  available=[fixture(12041,"请求边界暂停测试","暂停制作")];
  const sourceId=available[0].series_id;
  const series=await db.series.create({data:{title:available[0].title,normalizedTitle:available[0].title,producer:"暂停制作"}});
  await db.season.create({data:{sourceId,seriesId:series.id,title:available[0].title,producer:"暂停制作"}});
  await db.catalogJob.deleteMany();
  const job=await db.catalogJob.create({data:{key:`pause-real:${sourceId}`,kind:"season-sync",sourceId}});
  const calls=sourceCalls.length;
  try {
    await setQuarterPaused(false);
    globalThis.fetch=async (...args: Parameters<typeof fetch>)=>{
      const response=await fetchBefore(...args);
      if(new URL(String(args[0])).pathname==="/episodes") await setQuarterPaused(true);
      return response;
    };
    await processCatalogJobs(1);
    const paused=await db.catalogJob.findUniqueOrThrow({where:{id:job.id}});
    assert.equal(paused.status,"PENDING"); assert.equal(paused.attempts,0); assert.equal(paused.error,null);
    assert.equal((await db.season.findUniqueOrThrow({where:{sourceId}})).syncError,null);
    assert.ok(sourceCalls.slice(calls).includes("/episodes"));
    assert.ok(!sourceCalls.slice(calls).includes("/season-identity"));
    globalThis.fetch=fetchBefore;
    await setQuarterPaused(false);
    await processCatalogJobs(1);
    assert.equal((await db.catalogJob.findUniqueOrThrow({where:{id:job.id}})).status,"DONE");
    assert.equal((await db.catalogJob.findFirstOrThrow({where:{sourceId,kind:"season-discovery"}})).status,"PENDING");
  } finally {
    globalThis.fetch=fetchBefore;available=before;
    await db.catalogJob.deleteMany({where:{sourceId}});
    await db.series.delete({where:{id:series.id}});
    await setQuarterPaused(false);
  }
});

test("暂停阻止订阅定时检查，恢复后使用短事务租约处理", async()=>{
  const {setQuarterPaused}=await import("../../src/lib/quarter-control");
  await db.catalogJob.deleteMany();
  await db.jobRun.deleteMany();
  const s=await db.series.create({data:{title:"暂停订阅测试",normalizedTitle:"暂停订阅测试"}});
  await db.season.create({data:{sourceId:"subscription-pause-fixture",title:"暂停订阅测试",seriesId:s.id}});
  await db.subscription.create({data:{userId:a.id,seriesId:s.id,baselineIds:["subscription-pause-fixture"]}});
  try {
    await setQuarterPaused(true);
    const calls=sourceCalls.length;
    await tick();
    assert.equal(sourceCalls.length,calls);
    assert.equal(await db.jobRun.count({where:{key:{endsWith:`:${s.id}`}}}),0);
    // Seed an old lease to also verify recovery after resuming.
    const pending=await db.jobRun.create({data:{key:`seasons:2000-01-01-00:${s.id}`}});
    // Expired leases can be reclaimed without waiting for a process restart.
    await db.jobRun.update({where:{key:pending.key},data:{status:"RUNNING:dead-worker",lockedUntil:new Date(0)}});
    await setQuarterPaused(false);
    await tick();
    const completed=await db.jobRun.findUniqueOrThrow({where:{key:pending.key}});
    assert.equal(completed.status,"DONE");assert.equal(completed.lockedUntil,null);
    assert.ok(sourceCalls.length>calls);
  } finally {
    await db.series.delete({where:{id:s.id}});
    await db.jobRun.deleteMany({where:{key:{endsWith:`:${s.id}`}}});
    await setQuarterPaused(false);
  }
});

test("订阅调度暂停不新增、跨时段只保留未完成检查，并发和合并不破坏去重或重试", async () => {
  const { scheduleSubscriptionJobs } = await import("../../src/lib/subscription-jobs");
  const { setQuarterPaused } = await import("../../src/lib/quarter-control");
  const { scheduleSlot } = await import("../../src/lib/rules");
  const s = await db.series.create({ data: { title: "任务去重测试", normalizedTitle: "任务去重测试" } });
  await db.subscription.create({ data: { userId: a.id, seriesId: s.id } });
  const where = { key: { endsWith: `:${s.id}` } };
  const now = new Date(), later = new Date(now.getTime() + 86400_000);
  try {
    await setQuarterPaused(true);
    await scheduleSubscriptionJobs(now);
    await scheduleSubscriptionJobs(later);
    assert.equal(await db.jobRun.count({ where }), 0);
    await setQuarterPaused(false);
    await Promise.all([scheduleSubscriptionJobs(now), scheduleSubscriptionJobs(now)]);
    assert.equal(await db.jobRun.count({ where }), 1);
    const job = await db.jobRun.findFirstOrThrow({ where });
    const backoff = new Date(later.getTime() + 300000);
    await db.jobRun.update({ where: { key: job.key }, data: { attempts: 2, error: "保留错误", availableAt: backoff } });
    await scheduleSubscriptionJobs(later);
    assert.equal(await db.jobRun.count({ where }), 1);
    // Simulate a backlog generated by the old version in the current slot.
    const currentKey = `seasons:${scheduleSlot(later)}:${s.id}`;
    await db.jobRun.create({ data: { key: currentKey } });
    await scheduleSubscriptionJobs(later);
    const retained = await db.jobRun.findUniqueOrThrow({ where: { key: job.key } });
    assert.equal(retained.attempts, 2);
    assert.equal(retained.error, "保留错误");
    assert.equal(retained.availableAt.getTime(), backoff.getTime());
    assert.equal(await db.jobRun.findUnique({ where: { key: currentKey } }), null);
    await db.jobRun.update({ where: { key: job.key }, data: { status: "FAILED", finishedAt: later, attempts: 3 } });
    await scheduleSubscriptionJobs(later);
    assert.equal(await db.jobRun.count({ where }), 1); // current slot still dedupes
    await scheduleSubscriptionJobs(new Date(later.getTime() + 6 * 3600_000));
    assert.equal(await db.jobRun.count({ where }), 2); // future slots still run
    // Finishing an old slot's task counts as this slot's check, too.
    const future = new Date(later.getTime() + 12 * 3600_000);
    const outstanding = await db.jobRun.findFirstOrThrow({ where: { ...where, finishedAt: null } });
    await scheduleSubscriptionJobs(future);
    await db.jobRun.update({ where: { key: outstanding.key }, data: { status: "DONE", finishedAt: future } });
    await scheduleSubscriptionJobs(future);
    assert.equal(await db.jobRun.count({ where }), 2);
  } finally {
    await db.jobRun.deleteMany({ where });
    await db.series.delete({ where: { id: s.id } });
    await setQuarterPaused(false);
  }
});

test("JobRun 历史统一保留七天，分批清理且保护未完成任务、租约和修复撤销基线", async () => {
  const { maintainSubscriptionJobs } = await import("../../src/lib/subscription-jobs");
  const now = new Date(), old = new Date(now.getTime() - 8 * 86400_000);
  const prefix = "seasons:retention-fixture:";
  const baselineKey = "auto-baseline:retention-fixture:protected";
  const log = await db.quarterRepairLog.create({ data: {
    repairId: "retention-fixture", actorId: admin.id, before: { jobs: [] }, after: { jobs: [{ key: baselineKey }] },
  } });
  try {
    await db.quarterControl.update({ where: { id: "global" }, data: { jobMaintenanceAt: null } });
    await db.jobRun.createMany({ data: [
      ...Array.from({ length: 1001 }, (_, i) => ({ key: `${prefix}${i}`, status: "DONE", finishedAt: old })),
      { key: `${prefix}failed`, status: "FAILED", attempts: 3, error: "失败", finishedAt: old },
      { key: "auto-baseline:retention-fixture:expired", status: "DONE", finishedAt: old },
      { key: baselineKey, status: "DONE", finishedAt: old },
      { key: `${prefix}pending`, startedAt: old },
      { key: `${prefix}retry`, attempts: 2, availableAt: new Date(now.getTime() + 300000) },
      { key: `${prefix}running`, status: "RUNNING:test", lockedUntil: new Date(now.getTime() + 180000) },
      { key: `${prefix}recent`, status: "DONE", finishedAt: new Date(now.getTime() - 6 * 86400_000) },
      { key: `${prefix}boundary`, status: "DONE", finishedAt: new Date(now.getTime() - 7 * 86400_000) },
    ] });
    assert.equal(await maintainSubscriptionJobs(now), 1000);
    assert.equal((await db.quarterControl.findUniqueOrThrow({ where: { id: "global" } })).jobMaintenanceAt, null);
    assert.equal(await maintainSubscriptionJobs(now), 3);
    assert.equal(await db.jobRun.count({ where: { key: { startsWith: prefix } } }), 5);
    assert.ok(await db.jobRun.findUnique({ where: { key: baselineKey } }));
    assert.equal(await maintainSubscriptionJobs(now), 0);
    // Once undo protection is released, the baseline history can expire too.
    await db.quarterRepairLog.update({ where: { id: log.id }, data: { undoneAt: now } });
    await maintainSubscriptionJobs(new Date(now.getTime() + 86400_000));
    assert.equal(await db.jobRun.findUnique({ where: { key: baselineKey } }), null);
  } finally {
    await db.jobRun.deleteMany({ where: { OR: [{ key: { startsWith: prefix } }, { key: { startsWith: "auto-baseline:retention-fixture:" } }] } });
    await db.quarterRepairLog.delete({ where: { id: log.id } });
  }
});

test("季度后台在数据库聚合历史统计，只返回五十条明细并优先展示运行任务", async () => {
  const { quarterTaskState } = await import("../../src/lib/quarter-control");
  await db.jobRun.deleteMany();
  await db.catalogJob.deleteMany();
  const now = new Date();
  await db.jobRun.createMany({ data: [
    ...Array.from({ length: 80 }, (_, i) => ({ key: `seasons:stats:done${i}`, status: "DONE", finishedAt: now })),
    ...Array.from({ length: 60 }, (_, i) => ({ key: `seasons:stats:failed${i}`, status: "FAILED", attempts: 3, error: "失败", finishedAt: now })),
    ...Array.from({ length: 5 }, (_, i) => ({ key: `seasons:stats:retry${i}`, availableAt: new Date(now.getTime() + 60000) })),
    { key: "seasons:stats:running", status: "RUNNING:test", lockedUntil: new Date(now.getTime() + 180000) },
    { key: "seasons:stats:expired", status: "RUNNING:expired", lockedUntil: new Date(0) },
  ] });
  try {
    const state = await quarterTaskState();
    const group = state.groups.find(g => g.kind === "subscription")!;
    assert.equal(group.total, 147);
    assert.equal(group.done, 80);
    assert.equal(group.failed, 60);
    assert.equal(group.retry, 5);
    assert.equal(group.running, 1);
    assert.equal(group.pending, 1);
    assert.equal(state.items.length, 50);
    assert.equal(state.items[0].id, "seasons:stats:running");
    assert.ok(state.items.every(item => item.state !== "done"));
  } finally {
    await db.jobRun.deleteMany({ where: { key: { startsWith: "seasons:stats:" } } });
  }
});
