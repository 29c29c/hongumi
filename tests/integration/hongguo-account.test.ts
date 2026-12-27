import "dotenv/config";
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { db } from "../../src/lib/db";
import { coverKey, coverUrl, queueCover } from "../../src/lib/cover-archive";
import { newSession, SESSION_COOKIE } from "../../src/lib/auth";
import {
  AccountError,
  encryptAccount,
} from "../../src/lib/hongguo-account-rules";
import {
  startQr,
  cancelQr,
  unbindHongguo,
  requestHongguoSync,
  requestHongguoImport,
  retryHongguoImport,
  processHongguoJobs,
  hongguoLibrary,
  hongguoAccountState,
  scheduleHongguoSeasonSync,
  type AccountAdapter,
} from "../../src/lib/hongguo-account";
import { GET, POST } from "../../src/app/api/hongguo/[...path]/route";
if (!process.env.DATABASE_URL?.split("?")[0].endsWith("_test"))
  throw new Error("Dedicated _test DB required");
const sid = "9904293880799185982",
  other = "9904293880799185983";
let alice: string, bob: string, token: string;
const item = (sourceId = sid) => ({
  sourceId,
  title: "账号片单测试短剧",
  summary: "同步测试",
  cover: "",
  episodeCount: 1,
  online: true,
});
const credentials = {
  cookies: [],
  token: "private-test-token",
  device: {
    device_id: "123456789012345",
    iid: "123456789012346",
    cdid: "12345678-1234-1234-1234-123456789012",
  },
};
const adapter: AccountAdapter = {
  createQr: async () => ({
    context: { ...credentials, qrToken: "secret-qr-token" },
    image: "data:image/png;base64,aW1hZ2U=",
    expiresAt: new Date(Date.now() + 120000),
  }),
  pollQr: async (context) => ({ state: "confirmed", context }),
  verify: async () => ({
    uid: "12345678901234",
    name: "测试红果账号",
    credentials,
  }),
  page: async (_c, _u, category, _cursor, online) => ({
    items: category === "reservation" && !online ? [] : [item()],
    next: null,
    complete: true,
    unresolved: 0,
  }),
  pace: async (_uid, fn) => fn(),
  detail: async (sourceId) => ({
    ...item(sourceId),
    producer: "",
    status: "",
    metadata: {},
    episodes: [
      {
        sourceId: "9904293880799185999",
        number: 1,
        title: "第一集",
        duration: 0,
      },
    ],
  }),
};
async function ready() {
  await db.hongguoJob.updateMany({
    where: {
      binding: { userId: alice },
      status: { in: ["PENDING", "RUNNING"] },
    },
    data: { availableAt: new Date(0) },
  });
  await db.hongguoQr.updateMany({
    where: { userId: alice },
    data: { availableAt: new Date(0) },
  });
}
async function step(a = adapter) {
  await ready();
  await processHongguoJobs(a);
}
async function drain(a = adapter) {
  for (let n = 0; n < 30; n++) {
    await step(a);
    const count = await db.hongguoJob.count({
      where: {
        binding: { userId: alice },
        status: { in: ["PENDING", "RUNNING"] },
      },
    });
    if (!count) return;
  }
  throw new Error("fixture jobs did not drain");
}
async function bind() {
  const qr = await startQr(alice);
  await step();
  await step();
  assert.equal(
    (await db.hongguoQr.findUniqueOrThrow({ where: { id: qr.operationId } }))
      .status,
    "BOUND",
  );
  await drain();
  return db.hongguoBinding.findUniqueOrThrow({ where: { userId: alice } });
}
async function sync(a = adapter) {
  await db.hongguoBinding.update({
    where: { userId: alice },
    data: { lastRequestedAt: new Date(0) },
  });
  await requestHongguoSync(alice);
  await drain(a);
}
before(async () => {
  await db.season.deleteMany({ where: { sourceId: { in: [sid, other] } } });
  await db.catalogJob.deleteMany({ where: { sourceId: { in: [sid, other] } } });
  process.env.HONGGUO_ACCOUNT_ENABLED = "true";
  process.env.HONGGUO_ACCOUNT_KEY = "ab".repeat(32);
  await db.user.deleteMany({
    where: { username: { in: ["hg-test-alice", "hg-test-bob"] } },
  });
  alice = (
    await db.user.create({
      data: {
        username: "hg-test-alice",
        email: "hg-alice@test.invalid",
        passwordHash: "fixture",
        verifiedAt: new Date(),
      },
    })
  ).id;
  bob = (
    await db.user.create({
      data: {
        username: "hg-test-bob",
        email: "hg-bob@test.invalid",
        passwordHash: "fixture",
        verifiedAt: new Date(),
      },
    })
  ).id;
  token = (await newSession(bob)).token;
});
after(async () => {
  await db.user.deleteMany({ where: { id: { in: [alice, bob] } } });
  await db.$disconnect();
});
test("扫码后首次同步三类，数据库按作品去重并保留分类，多次浏览不访问来源", async () => {
  const binding = await bind();
  assert.ok(!binding.credentials.includes("private-test-token"));
  assert.equal(
    await db.hongguoMember.count({ where: { bindingId: binding.id } }),
    3,
  );
  const library = await hongguoLibrary(alice, { catalogued: "no" });
  assert.equal(library.total, 1);
  assert.deepEqual([...library.rows[0].categories].sort(), [
    "favorite",
    "like",
    "reservation",
  ]);
  assert.equal((await hongguoLibrary(bob, { catalogued: "no" })).total, 0);
  const state = await hongguoAccountState(alice);
  assert.equal(state.sync?.filter((s) => s.status === "DONE").length, 3);
  assert.ok(!JSON.stringify(state).includes("private-test-token"));
  await assert.rejects(() => requestHongguoSync(alice), /5 分钟/);
});
test("待收录保存红果分页顺序，合并去重后分页，完整重同步更新顺序且部分同步保留旧序", async () => {
  const ids = Array.from({ length: 25 }, (_, n) =>
      String(9904293880799200000n + BigInt(n)),
    ),
    sequence = [...ids.slice(9).reverse(), ...ids.slice(0, 9)],
    liked = "9904293880799200100",
    reserved = "9904293880799200101",
    unreleased = "reservation:9904293880799200102",
    added = "9904293880799200103";
  const make = (sourceId: string) => ({
    ...item(sourceId),
    title: `顺序验证 ${sourceId}`,
  });
  const pageCalls: string[] = [];
  const ordered: AccountAdapter = {
    ...adapter,
    page: async (_c, _u, category, cursor = "0", online = true) => {
      pageCalls.push(`${category}:${cursor}:${online}`);
      const list =
        category === "favorite"
          ? cursor === "0"
            ? sequence.slice(0, 12)
            : [sequence[0], ...sequence.slice(12)]
          : category === "like"
            ? [sequence[20], liked]
            : online
              ? [sequence[10], reserved]
              : [unreleased];
      return {
        items: list.map((id) => ({ ...make(id), online })),
        next: category === "favorite" && cursor === "0" ? "12" : null,
        complete: true,
        unresolved: 0,
      };
    },
  };
  const query = { catalogued: "no", q: "顺序验证" };
  try {
    await sync(ordered);
    const binding = await db.hongguoBinding.findUniqueOrThrow({
      where: { userId: alice },
    });
    const stored = await db.hongguoMember.findMany({
      where: { bindingId: binding.id, category: "favorite" },
      orderBy: { sourcePosition: "asc" },
    });
    assert.deepEqual(
      stored.map((m) => m.sourceId),
      sequence,
    );
    assert.deepEqual(
      stored.map((m) => m.sourcePosition),
      sequence.map((_, i) => i),
    );
    assert.equal(pageCalls.filter((c) => c.startsWith("favorite:")).length, 2);
    // Arbitrary sync timestamps and website collection timestamps never drive this view.
    await db.hongguoMember.updateMany({
      where: { bindingId: binding.id, sourceId: sequence.at(-1) },
      data: { syncedAt: new Date("2099-01-01") },
    });
    const first = await hongguoLibrary(alice, query),
      second = await hongguoLibrary(alice, { ...query, page: "2" });
    assert.equal(first.sourceOrderReady, true);
    assert.equal(first.total, 28);
    assert.deepEqual(
      [...first.rows, ...second.rows].map((r) => r.sourceId),
      [...sequence, liked, reserved, unreleased],
    );
    const descending = { ...query, order: "desc" };
    const reversed = [...sequence].reverse();
    assert.deepEqual(
      [
        ...(await hongguoLibrary(alice, descending)).rows,
        ...(await hongguoLibrary(alice, { ...descending, page: "2" })).rows,
      ].map((r) => r.sourceId),
      [unreleased, reserved, liked, ...reversed],
    );
    assert.deepEqual(
      (
        await hongguoLibrary(alice, {
          ...descending,
          category: "favorite",
          page: "2",
        })
      ).rows.map((r) => r.sourceId),
      reversed.slice(20),
    );
    assert.deepEqual(
      (
        await hongguoLibrary(alice, { ...descending, category: "like" })
      ).rows.map((r) => r.sourceId),
      [liked, sequence[20]],
    );
    assert.deepEqual(
      (
        await hongguoLibrary(alice, { ...descending, category: "reservation" })
      ).rows.map((r) => r.sourceId),
      [unreleased, reserved, sequence[10]],
    );
    assert.deepEqual(
      (
        await hongguoLibrary(alice, {
          ...descending,
          q: `顺序验证 ${sequence[0]}`,
        })
      ).rows.map((r) => r.sourceId),
      [sequence[0]],
    );
    assert.deepEqual(
      (await hongguoLibrary(alice, { ...query, order: "invalid" })).rows.map(
        (r) => r.sourceId,
      ),
      first.rows.map((r) => r.sourceId),
    );
    assert.deepEqual(
      (
        await hongguoLibrary(alice, {
          ...query,
          category: "favorite",
          page: "2",
        })
      ).rows.map((r) => r.sourceId),
      sequence.slice(20),
    );
    assert.deepEqual(
      (await hongguoLibrary(alice, { ...query, category: "like" })).rows.map(
        (r) => r.sourceId,
      ),
      [sequence[20], liked],
    );
    assert.deepEqual(
      (
        await hongguoLibrary(alice, { ...query, category: "reservation" })
      ).rows.map((r) => r.sourceId),
      [sequence[10], reserved, unreleased],
    );
    // API consumers receive the same server-side pagination and readiness flag.
    const { token: ownToken } = await newSession(alice);
    const response = await GET(
      new NextRequest(
        "http://localhost/api/hongguo/library?catalogued=no&category=favorite&page=2&order=desc",
        { headers: { cookie: `${SESSION_COOKIE}=${ownToken}` } },
      ),
      { params: Promise.resolve({ path: ["library"] }) },
    );
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.sourceOrderReady, true);
    assert.deepEqual(
      payload.rows.map((r: { sourceId: string }) => r.sourceId),
      reversed.slice(20),
    );
    assert.equal(pageCalls.length, 5); // browsing never calls the source adapter
    // Simulate a pre-migration snapshot; no fabricated timestamp/order backfill.
    await db.hongguoMember.updateMany({
      where: { bindingId: binding.id, category: "favorite" },
      data: { sourcePosition: null },
    });
    assert.equal(
      (await hongguoLibrary(alice, { ...query, category: "favorite" }))
        .sourceOrderReady,
      false,
    );
    const reverse = [...sequence].reverse();
    await sync({
      ...ordered,
      page: async (c, u, cat, cur, on) =>
        cat === "favorite"
          ? {
              items: reverse.map(make),
              next: null,
              complete: true,
              unresolved: 0,
            }
          : ordered.page(c, u, cat, cur, on),
    });
    assert.deepEqual(
      (
        await hongguoLibrary(alice, { ...query, category: "favorite" })
      ).rows.map((r) => r.sourceId),
      reverse.slice(0, 20),
    );
    await sync({
      ...ordered,
      page: async (c, u, cat, cur, on) =>
        cat === "favorite"
          ? {
              items: [make(reverse[15]), make(added)],
              next: null,
              complete: false,
              unresolved: 0,
            }
          : ordered.page(c, u, cat, cur, on),
    });
    const partial = await db.hongguoMember.findMany({
      where: { bindingId: binding.id, category: "favorite" },
      orderBy: [
        { sourcePosition: { sort: "asc", nulls: "last" } },
        { sourceId: "asc" },
      ],
    });
    assert.deepEqual(
      partial.map((m) => m.sourceId),
      [...reverse, added],
    );
    assert.equal(partial.at(-1)?.sourcePosition, null);
    assert.deepEqual(
      (
        await hongguoLibrary(alice, {
          ...descending,
          category: "favorite",
          page: "1",
        })
      ).rows
        .slice(0, 1)
        .map((r) => r.sourceId),
      [added],
    );
    assert.equal(
      (await hongguoLibrary(alice, { ...query, category: "favorite" }))
        .sourceOrderReady,
      false,
    );
    // A failed category read must retain exactly the last stored order too.
    await sync({
      ...ordered,
      page: async (c, u, cat, cur, on) => {
        if (cat === "favorite")
          throw new AccountError("NETWORK", "测试来源暂不可用");
        return ordered.page(c, u, cat, cur, on);
      },
    });
    assert.deepEqual(
      (
        await db.hongguoMember.findMany({
          where: { bindingId: binding.id, category: "favorite" },
          orderBy: [
            { sourcePosition: { sort: "asc", nulls: "last" } },
            { sourceId: "asc" },
          ],
        })
      ).map((m) => m.sourceId),
      [...reverse, added],
    );
  } finally {
    await sync(adapter);
  }
});
test("分类失败保留旧快照，完整空快照可移除分类；不完整快照仅合并", async () => {
  await sync({
    ...adapter,
    page: async (c, u, cat, cur, on) =>
      cat === "favorite"
        ? { items: [item(other)], next: null, complete: false, unresolved: 0 }
        : cat === "like"
          ? { items: [], next: null, complete: true, unresolved: 0 }
          : Promise.reject(new AccountError("FORMAT", "预约接口不可用")),
  });
  const rows = await hongguoLibrary(alice, { catalogued: "no" });
  assert.equal(rows.total, 2);
  const state = await hongguoAccountState(alice);
  assert.equal(
    state.sync?.find((s) => s.category === "favorite")?.status,
    "PARTIAL",
  );
  assert.equal(
    state.sync?.find((s) => s.category === "reservation")?.status,
    "FAILED",
  );
  assert.equal(
    (await hongguoLibrary(alice, { catalogued: "no", category: "like" })).total,
    0,
  );
  assert.equal(
    (await hongguoLibrary(alice, { catalogued: "no", category: "reservation" }))
      .total,
    1,
  );
});
test("异常重复页不会覆盖旧片单，失效租约恢复继续处理", async () => {
  await db.hongguoBinding.update({
    where: { userId: alice },
    data: { lastRequestedAt: new Date(0) },
  });
  await requestHongguoSync(alice);
  await db.hongguoJob.updateMany({
    where: { binding: { userId: alice }, status: "PENDING" },
    data: { status: "RUNNING", lease: "expired", lockedUntil: new Date(0) },
  });
  await drain({
    ...adapter,
    page: async () => ({
      items: [item(other)],
      next: "20",
      complete: false,
      unresolved: 0,
    }),
  });
  assert.equal(
    (await hongguoLibrary(alice, { catalogued: "no", category: "reservation" }))
      .total,
    1,
  );
  assert.equal(
    (await hongguoAccountState(alice)).sync?.filter(
      (s) => s.status === "FAILED",
    ).length,
    3,
  );
});
test("读取接口按用户归属鉴权，GET 不轮询上游；写请求拒绝跨站", async () => {
  const request = (url: string) =>
    new NextRequest(`http://localhost:3000/api/hongguo/${url}`, {
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
    });
  const params = (path: string[]) => ({ params: Promise.resolve({ path }) });
  const latest = await db.hongguoJob.findFirstOrThrow({
    where: { binding: { userId: alice } },
  });
  assert.equal(
    (await GET(request(`jobs/${latest.id}`), params(["jobs", latest.id])))
      .status,
    404,
  );
  assert.equal(
    (
      await GET(
        new NextRequest("http://localhost/api/hongguo/account"),
        params(["account"]),
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await POST(
        new NextRequest("http://localhost:3000/api/hongguo/unbind", {
          method: "POST",
          headers: {
            cookie: `${SESSION_COOKIE}=${token}`,
            Origin: "https://evil.example",
            "Content-Type": "application/json",
          },
          body: "{}",
        }),
        params(["unbind"]),
      )
    ).status,
    403,
  );
});
test("批量收录完整分集后排队补全季度，不创建个人收藏；重复提交返回在途任务", async () => {
  await sync();
  const rows = await hongguoLibrary(alice, { catalogued: "no" });
  await assert.rejects(
    () => requestHongguoImport(bob, [rows.rows[0].id]),
    /绑定/,
  );
  const first = await requestHongguoImport(alice, [rows.rows[0].id]);
  const again = await requestHongguoImport(alice, [rows.rows[0].id]);
  assert.equal(first.jobId, again.jobId);
  await drain();
  const season = await db.season.findUniqueOrThrow({
    where: { sourceId: sid },
  });
  assert.equal(await db.episode.count({ where: { seasonId: season.id } }), 1);
  assert.equal(
    await db.collection.count({ where: { seasonId: season.id } }),
    0,
  );
  assert.equal(
    (
      await db.catalogJob.findFirstOrThrow({
        where: { sourceId: sid, kind: "season-sync" },
      })
    ).status,
    "PENDING",
  );
  assert.equal(
    await db.catalogJob.count({
      where: {
        sourceId: sid,
        kind: { in: ["season-sync", "season-discovery"] },
      },
    }),
    1,
  );
  assert.equal((await hongguoLibrary(alice, { catalogued: "yes" })).total, 1);
  const cover = "https://cover.example.invalid/hongguo-library.jpg";
  await db.season.update({ where: { id: season.id }, data: { cover } });
  await db.$transaction((tx) => queueCover(tx, cover));
  const library = await hongguoLibrary(alice, { catalogued: "yes" });
  assert.equal(library.rows[0].cover, coverUrl(cover));
  // An unimported private library cover does not create a public archive.
  const privateCover = "https://cover.example.invalid/private-library.jpg";
  const binding = await db.hongguoBinding.findUniqueOrThrow({
    where: { userId: alice },
  });
  await db.hongguoMember.create({
    data: {
      bindingId: binding.id,
      sourceId: "9912167247230078016",
      category: "like",
      title: "私有片单封面",
      cover: privateCover,
    },
  });
  assert.equal(
    (await hongguoLibrary(alice, { catalogued: "no", q: "私有片单封面" }))
      .rows[0].cover,
    privateCover,
  );
  assert.equal(
    await db.coverAsset.count({ where: { id: coverKey(privateCover) } }),
    0,
  );
  await db.hongguoMember.deleteMany({
    where: { bindingId: binding.id, sourceId: "9912167247230078016" },
  });
});
test("已存在条目的批量收录复用在途季度补全任务，旧批次只补建一次且不重置失败次数", async () => {
  const season = await db.season.findUniqueOrThrow({
    where: { sourceId: sid },
  });
  const member = (await hongguoLibrary(alice, { catalogued: "yes" })).rows.find(
    (r) => r.sourceId === sid,
  )!;
  const queued = await db.catalogJob.findFirstOrThrow({
    where: { sourceId: sid, kind: "season-sync" },
  });
  await db.catalogJob.update({
    where: { id: queued.id },
    data: { status: "RUNNING:test", lockedUntil: new Date(Date.now() + 60000) },
  });
  await requestHongguoImport(alice, [member.id]);
  await drain({
    ...adapter,
    detail: async () => {
      assert.fail("已收录不能再次同步读取分集");
    },
  });
  assert.equal(
    await db.catalogJob.count({
      where: { sourceId: sid, kind: "season-sync" },
    }),
    1,
  );
  assert.equal(
    (await db.catalogJob.findUniqueOrThrow({ where: { id: queued.id } }))
      .status,
    "RUNNING:test",
  );
  await db.catalogJob.delete({ where: { id: queued.id } });
  process.env.HONGGUO_ACCOUNT_ENABLED = "false";
  try {
    await scheduleHongguoSeasonSync();
    assert.equal(
      await db.catalogJob.count({
        where: { sourceId: sid, kind: "season-sync" },
      }),
      0,
    );
  } finally {
    process.env.HONGGUO_ACCOUNT_ENABLED = "true";
  }
  const block = await db.catalogBlock.create({
    data: { kind: "season", sourceId: sid, title: season.title },
  });
  try {
    await scheduleHongguoSeasonSync();
    assert.equal(
      await db.catalogJob.count({
        where: { sourceId: sid, kind: "season-sync" },
      }),
      0,
    );
  } finally {
    await db.catalogBlock.delete({ where: { id: block.id } });
  }
  await Promise.all([scheduleHongguoSeasonSync(), scheduleHongguoSeasonSync()]);
  assert.equal(
    await db.catalogJob.count({
      where: { sourceId: sid, kind: "season-sync" },
    }),
    1,
  );
  const restored = await db.catalogJob.findFirstOrThrow({
    where: { sourceId: sid, kind: "season-sync" },
  });
  assert.equal(restored.status, "PENDING");
  await db.catalogJob.update({
    where: { id: restored.id },
    data: { status: "FAILED", attempts: 3, error: "fixture failure" },
  });
  await scheduleHongguoSeasonSync();
  const failed = await db.catalogJob.findUniqueOrThrow({
    where: { id: restored.id },
  });
  assert.equal(failed.status, "FAILED");
  assert.equal(failed.attempts, 3);
  assert.equal(failed.error, "fixture failure");
  await db.catalogJob.update({
    where: { id: restored.id },
    data: { status: "DONE" },
  });
  await scheduleHongguoSeasonSync();
  assert.equal(
    (await db.catalogJob.findUniqueOrThrow({ where: { id: restored.id } }))
      .status,
    "DONE",
  );
});

test("待上线与管理员屏蔽不能绕过收录，风险响应暂停同步", async () => {
  await sync({
    ...adapter,
    page: async (_c, _u, category) => ({
      items: [{ ...item(other), online: category !== "reservation" }],
      next: null,
      complete: true,
      unresolved: 0,
    }),
  });
  const binding = await db.hongguoBinding.findUniqueOrThrow({
    where: { userId: alice },
  });
  const reserved = await db.hongguoMember.findFirstOrThrow({
    where: { bindingId: binding.id, category: "reservation" },
  });
  await assert.rejects(
    () => requestHongguoImport(alice, [reserved.id]),
    /待上线/,
  );
  const favorite = await db.hongguoMember.findFirstOrThrow({
    where: { bindingId: binding.id, category: "favorite" },
  });
  await db.catalogBlock.create({
    data: { kind: "season", sourceId: other, title: "屏蔽测试" },
  });
  await assert.rejects(
    () => requestHongguoImport(alice, [favorite.id]),
    /屏蔽/,
  );
  await db.catalogBlock.deleteMany({ where: { sourceId: other } });
  await sync({
    ...adapter,
    page: async () => {
      throw new AccountError("RISK", "需要验证");
    },
  });
  assert.equal(
    (await db.hongguoBinding.findUniqueOrThrow({ where: { userId: alice } }))
      .status,
    "RESTRICTED",
  );
  assert.equal(
    await db.hongguoJob.count({
      where: { bindingId: binding.id, status: "PAUSED" },
    }),
    3,
  );
});
test("取消后的扫码确认无法换绑；解绑清除快照而保留公共条目", async () => {
  const q = await startQr(alice);
  await step();
  const current = (
    await db.hongguoBinding.findUniqueOrThrow({ where: { userId: alice } })
  ).id;
  await step({
    ...adapter,
    verify: async (c) => {
      await cancelQr(alice, q.operationId);
      return adapter.verify(c);
    },
  });
  assert.equal(
    (await db.hongguoBinding.findUniqueOrThrow({ where: { userId: alice } }))
      .id,
    current,
  );
  await unbindHongguo(alice);
  assert.equal((await hongguoLibrary(alice, { catalogued: "no" })).total, 0);
  assert.ok(await db.season.findUnique({ where: { sourceId: sid } }));
});
test("收录详情请求期间解绑，迟到结果不入库", async () => {
  await bind();
  await sync({
    ...adapter,
    page: async () => ({
      items: [item(other)],
      next: null,
      complete: true,
      unresolved: 0,
    }),
  });
  const member = (await hongguoLibrary(alice, { catalogued: "no" })).rows[0];
  await requestHongguoImport(alice, [member.id]);
  await step({
    ...adapter,
    detail: async (id) => {
      await unbindHongguo(alice);
      return adapter.detail(id);
    },
  });
  assert.equal(await db.season.count({ where: { sourceId: other } }), 0);
});

test("只读片单分页、跨类过滤；换绑后旧账号不会出现在新快照", async () => {
  const binding = await bind();
  await db.hongguoMember.createMany({
    data: Array.from({ length: 23 }, (_, i) => ({
      bindingId: binding.id,
      category: "favorite",
      sourceId: `990429388079918${6100 + i}`,
      title: `分页测试 ${i}`,
      online: true,
    })),
  });
  const first = await hongguoLibrary(alice, {
      catalogued: "no",
      category: "favorite",
    }),
    second = await hongguoLibrary(alice, {
      catalogued: "no",
      category: "favorite",
      page: "2",
    });
  assert.equal(first.rows.length, 20);
  assert.equal(second.rows.length, 3);
  assert.equal(first.pages, 2);
  assert.equal(
    new Set([...first.rows, ...second.rows].map((r) => r.sourceId)).size,
    23,
  );
  const search = await hongguoLibrary(alice, {
    catalogued: "no",
    category: "favorite",
    q: "分页测试 22",
  });
  assert.equal(search.total, 1);
  await unbindHongguo(alice);
});

test("全站数据库请求租约串行执行，限流后不再请求来源", async () => {
  const { pacedAccount } = await import("../../src/lib/hongguo-account-source");
  let active = 0,
    max = 0,
    requests = 0;
  const action = () =>
    pacedAccount("fixture-uid", async () => {
      active++;
      max = Math.max(max, active);
      requests++;
      await new Promise((r) => setTimeout(r, 20));
      active--;
    });
  await Promise.all([action(), action()]);
  assert.equal(max, 1);
  assert.equal(requests, 2);
  await assert.rejects(
    () =>
      pacedAccount("fixture-uid", async () => {
        throw new AccountError("RATE", "冷却", 120000);
      }),
    /冷却/,
  );
  await assert.rejects(action, /冷却/);
  assert.equal(requests, 2);
  await db.hongguoGate.deleteMany();
});

test("手机资料仍是游客时不提交新绑定，旧片单保留且诊断仅含字段类型", async () => {
  const { verifyOfficialAccount } = await import(
    "../../src/lib/hongguo-account-source"
  );
  const previous = await bind();
  const qr = await startQr(alice);
  await step();
  const logs: string[] = [];
  const original = console.warn;
  try {
    console.warn = (...values: unknown[]) => {
      logs.push(values.join(" "));
    };
    await step({
      ...adapter,
      verify: async (credentials) =>
        verifyOfficialAccount(credentials, async () => ({
          code: 0,
          data: {
            user_id: "private-profile-id",
            user_name: "private-name",
            sessionid: "private-cookie",
            is_guest: true,
          },
        })),
    });
  } finally {
    console.warn = original;
  }
  const failed = await db.hongguoQr.findUniqueOrThrow({
    where: { id: qr.operationId },
  });
  assert.equal(failed.status, "FAILED");
  assert.match(failed.error || "", /HG_PROFILE_GUEST/);
  assert.equal(failed.context, "");
  assert.equal(
    (await db.hongguoBinding.findUniqueOrThrow({ where: { userId: alice } }))
      .id,
    previous.id,
  );
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes("profile-check"));
  assert.ok(logs[0].includes('"user_id":"string"'));
  assert.ok(
    !/private-profile-id|private-name|private-cookie|private-test-token/.test(
      logs[0],
    ),
  );
  await unbindHongguo(alice);
});

test("本站收藏筛选按本人全部状态与私密收藏判断，分类去重和分页计数一致", async () => {
  const binding = await bind();
  const statuses = ["WISH", "DOING", "DONE", "ON_HOLD", "DROPPED"] as const;
  const ids: string[] = [];
  for (let i = 0; i < 25; i++) {
    const sourceId = `99120000000000${String(i).padStart(5, "0")}`;
    const season = await db.season.create({
      data: {
        sourceId,
        title: `本站收藏筛选测试 ${i}`,
        series: {
          create: {
            title: `本站收藏筛选测试 ${i}`,
            normalizedTitle: `collection-filter-${i}`,
          },
        },
      },
    });
    ids.push(season.id);
    await db.hongguoMember.create({
      data: {
        bindingId: binding.id,
        category: "favorite",
        sourceId,
        title: season.title,
      },
    });
    if (i === 0 || i === 5)
      await db.hongguoMember.create({
        data: {
          bindingId: binding.id,
          category: "like",
          sourceId,
          title: season.title,
        },
      });
    if (i < 5)
      await db.collection.create({
        data: {
          userId: alice,
          seasonId: season.id,
          status: statuses[i],
          private: i === 0,
        },
      });
    if (i === 5)
      await db.collection.create({
        data: {
          userId: bob,
          seasonId: season.id,
          status: "DONE",
          private: true,
        },
      });
  }
  const query = {
    catalogued: "yes",
    category: "favorite",
    q: "本站收藏筛选测试",
  };
  const all = await hongguoLibrary(alice, query),
    yes = await hongguoLibrary(alice, { ...query, collected: "yes" }),
    no = await hongguoLibrary(alice, { ...query, collected: "no" });
  assert.equal(all.total, 25);
  assert.equal(all.pages, 2);
  assert.equal(yes.total, 5);
  assert.equal(yes.pages, 1);
  assert.equal(no.total, 20);
  assert.equal(no.pages, 1);
  assert.equal(yes.rows.filter((r) => r.private).length, 1);
  assert.equal(
    (await hongguoLibrary(alice, { ...query, collected: "bad-value" })).total,
    25,
  );
  assert.equal(
    (
      await hongguoLibrary(alice, {
        ...query,
        category: "like",
        collected: "yes",
      })
    ).total,
    1,
  );
  assert.equal(
    (
      await hongguoLibrary(alice, {
        ...query,
        category: "like",
        collected: "no",
      })
    ).total,
    1,
  );
  await db.collection.create({
    data: { userId: alice, seasonId: ids[6], status: "WISH" },
  });
  assert.equal(
    (await hongguoLibrary(alice, { ...query, collected: "no" })).total,
    19,
  );
  await db.collection.delete({
    where: { userId_seasonId: { userId: alice, seasonId: ids[0] } },
  });
  assert.equal(
    (await hongguoLibrary(alice, { ...query, collected: "yes" })).total,
    5,
  );
  await db.hongguoMember.create({
    data: {
      bindingId: binding.id,
      sourceId: "9912999999999999999",
      category: "favorite",
      title: "待收录筛选测试",
    },
  });
  assert.equal(
    (
      await hongguoLibrary(alice, {
        catalogued: "no",
        q: "待收录筛选测试",
        collected: "yes",
      })
    ).total,
    1,
  );
  const series = await db.season.findMany({
    where: { id: { in: ids } },
    select: { seriesId: true },
  });
  await db.season.deleteMany({ where: { id: { in: ids } } });
  await db.series.deleteMany({
    where: { id: { in: series.map((s) => s.seriesId) } },
  });
  await unbindHongguo(alice);
});

test("明确下架只标记该条目，后续正常作品继续收录，旧整批 502 提示清除", async () => {
  const { SourceReadError } = await import("../../src/lib/upstream");
  const candidates = ["9912047700000000011", "9912047700000000012"];
  await bind();
  try {
    await sync({
      ...adapter,
      page: async () => ({
        items: candidates.map((id) => ({
          ...item(id),
          title: `下架跳过验证 ${id}`,
        })),
        next: null,
        complete: true,
        unresolved: 0,
      }),
    });
    const members = (
      await hongguoLibrary(alice, { catalogued: "no", q: "下架跳过验证" })
    ).rows;
    const { jobId } = await requestHongguoImport(
      alice,
      members.map((m) => m.id),
    );
    const items = await db.hongguoImportItem.findMany({
      where: { jobId },
      orderBy: { id: "asc" },
    });
    const [gone, available] = items;
    await db.hongguoJob.update({
      where: { id: jobId },
      data: { error: "旧 HTTP 502", attempts: 1 },
    });
    const reads: string[] = [];
    const importing: AccountAdapter = {
      ...adapter,
      detail: async (sourceId) => {
        reads.push(sourceId);
        if (sourceId === gone.sourceId)
          throw new SourceReadError(
            "UNAVAILABLE",
            "untrusted raw message",
            502,
          );
        return adapter.detail(sourceId, { skipIdentity: true });
      },
    };
    await step(importing);
    const afterGone = await db.hongguoJob.findUniqueOrThrow({
      where: { id: jobId },
    });
    assert.equal(afterGone.status, "PENDING");
    assert.equal(afterGone.error, null);
    assert.equal(afterGone.attempts, 0);
    const unavailable = await db.hongguoImportItem.findUniqueOrThrow({
      where: { id: gone.id },
    });
    assert.equal(unavailable.status, "UNAVAILABLE");
    assert.match(unavailable.error!, /已下架，无法收录/);
    assert.ok(!unavailable.error!.includes("untrusted"));
    const pending = await hongguoLibrary(alice, { catalogued: "no" });
    assert.deepEqual(pending.rows.map(r => r.sourceId), [available.sourceId]);
    const removed = await hongguoLibrary(alice, { catalogued: "unavailable" });
    assert.equal(removed.total, 1);
    assert.equal(removed.rows[0].sourceId, gone.sourceId);
    assert.equal(removed.rows[0].unavailable, true);
    assert.equal(removed.rows[0].categories.length, 3);
    await drain(importing);
    assert.deepEqual(reads, [gone.sourceId, available.sourceId]);
    assert.equal(
      (
        await db.hongguoImportItem.findUniqueOrThrow({
          where: { id: available.id },
        })
      ).status,
      "DONE",
    );
    assert.equal(
      (await db.hongguoJob.findUniqueOrThrow({ where: { id: jobId } })).status,
      "PARTIAL",
    );
    assert.equal(
      await db.season.count({ where: { sourceId: gone.sourceId } }),
      0,
    );
    const saved = await db.season.findUniqueOrThrow({
      where: { sourceId: available.sourceId },
    });
    const stale = removed.rows[0];
    await assert.rejects(requestHongguoImport(alice, [stale.id]), /已下架/);
    await assert.rejects(retryHongguoImport(alice, jobId), /没有可重试/);
    await sync(); // Removed from the source, then seen again in all categories.
    await sync({
      ...adapter,
      page: async () => ({
        items: [item(gone.sourceId), item(other)],
        next: null, complete: true, unresolved: 0,
      }),
    });
    const afterSync = await hongguoLibrary(alice, {
      catalogued: "unavailable", q: "下架跳过验证", category: "like",
    });
    assert.deepEqual(afterSync.rows, [stale]);
    const remaining = await hongguoLibrary(alice, { catalogued: "no" });
    assert.equal(remaining.total, 1);
    assert.equal(remaining.rows[0].sourceId, other);
    const mixed = await requestHongguoImport(alice, [stale.id, remaining.rows[0].id]);
    assert.deepEqual(await db.hongguoImportItem.findMany({
      where: { jobId: mixed.jobId }, select: { sourceId: true },
    }), [{ sourceId: other }]);
    assert.equal(await db.episode.count({ where: { seasonId: saved.id } }), 1);
    assert.equal(
      await db.collection.count({ where: { seasonId: saved.id } }),
      0,
    );
  } finally {
    await unbindHongguo(alice);
    await db.season.deleteMany({ where: { sourceId: { in: candidates } } });
  }
});

test("收录遇到限流或风控仍暂停整批，不能跳过该项继续打请求", async () => {
  const { SourceReadError } = await import("../../src/lib/upstream");
  for (const failure of [
    new SourceReadError("RATE", "safe rate", 502),
    new AccountError("RISK", "需要验证"),
  ]) {
    await bind();
    try {
      // sid may already exist in the shared test catalogue, so use a fresh member.
      const b = await db.hongguoBinding.findUniqueOrThrow({
        where: { userId: alice },
      });
      const m = await db.hongguoMember.create({
        data: {
          bindingId: b.id,
          sourceId: "9912047700000000099",
          category: "favorite",
          title: "风险收录验证",
        },
      });
      const { jobId } = await requestHongguoImport(alice, [m.id]);
      let calls = 0;
      await step({
        ...adapter,
        detail: async () => {
          calls++;
          throw failure;
        },
      });
      assert.equal(calls, 1);
      assert.equal(
        (await db.hongguoJob.findUniqueOrThrow({ where: { id: jobId } }))
          .status,
        "PAUSED",
      );
      assert.equal(
        (await db.hongguoImportItem.findFirstOrThrow({ where: { jobId } }))
          .status,
        "PENDING",
      );
      await step({
        ...adapter,
        detail: async () => {
          assert.fail("暂停后不能自动继续请求");
        },
      });
    } finally {
      await unbindHongguo(alice);
    }
  }
});

test("空响应保留待收录和重试，明确下架仅影响本次绑定", async () => {
  const { SourceReadError } = await import("../../src/lib/upstream");
  await bind();
  try {
    await sync({
      ...adapter,
      page: async () => ({
        items: [item(other)], next: null, complete: true, unresolved: 0,
      }),
    });
    const pending = () => hongguoLibrary(alice, { catalogued: "no" });
    const member = (await pending()).rows[0];
    const batch = await requestHongguoImport(alice, [member.id]);
    await drain({
      ...adapter,
      detail: async () => { throw new SourceReadError("EMPTY", "empty", 502); },
    });
    assert.equal((await pending()).total, 1);
    const retry = await retryHongguoImport(alice, batch.jobId);
    await drain({
      ...adapter,
      detail: async () => { throw new SourceReadError("UNAVAILABLE", "gone", 502); },
    });
    assert.equal((await pending()).total, 0);
    await assert.rejects(retryHongguoImport(alice, batch.jobId), /已下架/);
    await assert.rejects(retryHongguoImport(alice, retry.jobId), /没有可重试/);
    const binding = await db.hongguoBinding.create({
      data: { userId: bob, uid: "111122223333", name: "另一个账号", credentials: "fixture" },
    });
    await db.hongguoMember.create({
      data: { bindingId: binding.id, category: "favorite", ...item(other) },
    });
    assert.equal((await hongguoLibrary(bob, { catalogued: "no" })).total, 1);
    assert.equal((await hongguoLibrary(bob, { catalogued: "unavailable" })).total, 0);
  } finally {
    await unbindHongguo(alice);
    await unbindHongguo(bob);
  }
});

test("元数据服务 502 保留未处理项并退避，不把整批盲目标为分集失败", async () => {
  const { SourceReadError } = await import("../../src/lib/upstream");
  await bind();
  await sync({
    ...adapter,
    page: async () => ({
      items: [item(other)],
      next: null,
      complete: true,
      unresolved: 0,
    }),
  });
  const member = (await hongguoLibrary(alice, { catalogued: "no" })).rows[0];
  const result = await requestHongguoImport(alice, [member.id]);
  const logs: string[] = [];
  const original = console.warn;
  try {
    console.warn = (...values: unknown[]) => logs.push(values.join(" "));
    await step({
      ...adapter,
      detail: async () => {
        throw new SourceReadError("HTTP", "private raw response", 502);
      },
    });
  } finally {
    console.warn = original;
  }
  const job = await db.hongguoJob.findUniqueOrThrow({
    where: { id: result.jobId },
    include: { items: true },
  });
  assert.equal(job.status, "PENDING");
  assert.equal(job.attempts, 1);
  assert.match(job.error || "", /HTTP 502/);
  assert.equal(job.items[0].status, "PENDING");
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes('"phase":"detail"'));
  assert.ok(!logs[0].includes("private raw response"));
  await unbindHongguo(alice);
});

test("搜索未命中让其他作品先行，延迟两轮后只保留仍失败的项，真实冲突不重试", async () => {
  const { SourceReadError } = await import("../../src/lib/upstream");
  const candidates = Array.from({ length: 4 }, (_, i) => "990429388079918610" + i);
  await bind();
  try {
    await sync({
      ...adapter,
      page: async () => ({
        items: candidates.map(id => item(id)), next: null, complete: true, unresolved: 0,
      }),
    });
    const rows = (await hongguoLibrary(alice, { catalogued: "no" })).rows;
    const { jobId } = await requestHongguoImport(alice, rows.map(r => r.id));
    const snapshot = () => db.hongguoJob.findUniqueOrThrow({
      where: { id: jobId }, include: { items: { orderBy: { id: "asc" } } },
    });
    const [later, missing, conflict, readyNow] = (await snapshot()).items;
    const reads: string[] = [];
    const importer: AccountAdapter = {
      ...adapter,
      detail: async (id) => {
        const retry = reads.includes(id);
        reads.push(id);
        if (id === later.sourceId && !retry)
          throw new SourceReadError("MISMATCH", "private", 502, { reason: "SEARCH_MISS" });
        if (id === missing.sourceId)
          throw new SourceReadError("INCOMPLETE", "private", 502,
            { reason: "DRAMA_MISS", declared: 187, listed: 181 });
        if (id === conflict.sourceId)
          throw new SourceReadError("MISMATCH", "private", 502, { reason: "FIRST_CONFLICT" });
        const detail = await adapter.detail(id, { skipIdentity: true });
        detail.episodes[0].sourceId = id + "1";
        return detail;
      },
    };
    for (let i = 0; i < 4; i++) await step(importer);
    const first = await snapshot();
    assert.deepEqual(first.items.map(i => i.status), ["PENDING", "PENDING", "FAILED", "DONE"]);
    assert.match(first.items[0].error!, /第 1\/2 次自动重试/);
    assert.match(first.items[2].error!, /首集 ID/);
    assert.deepEqual(reads, [later, missing, conflict, readyNow].map(i => i.sourceId));
    for (const [round, delay] of [[1, 60000], [2, 300000]]) {
      const start = Date.now();
      await step(importer);
      const waiting = await snapshot();
      assert.equal(waiting.phase, round);
      assert.ok(waiting.availableAt.getTime() >= start + delay);
      assert.equal(waiting.lease, null);
      const before = reads.length;
      await processHongguoJobs(importer);
      assert.equal(reads.length, before);
      if (round === 1) await step(importer);
      await step(importer);
    }
    await step(importer);
    const result = await snapshot();
    assert.equal(result.status, "PARTIAL");
    assert.deepEqual(result.items.map(i => i.status), ["DONE", "FAILED", "FAILED", "DONE"]);
    assert.equal(result.items[0].error, null);
    assert.match(result.items[1].error!, /187 集.*181 集.*自动重试已用尽/);
    assert.doesNotMatch(JSON.stringify(result.items), /private/);
    assert.deepEqual(reads.slice(4), [later.sourceId, missing.sourceId, missing.sourceId]);
  } finally {
    await unbindHongguo(alice);
    await db.catalogJob.deleteMany({ where: { sourceId: { in: candidates } } });
    await db.season.deleteMany({ where: { sourceId: { in: candidates } } });
  }
});
