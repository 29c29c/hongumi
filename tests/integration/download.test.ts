import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { NextRequest } from "next/server";
import { db } from "../../src/lib/db";
import { newSession } from "../../src/lib/auth";
import { execute } from "../../src/lib/commands";
import { GET } from "../../src/app/api/download/[...path]/route";
if (!process.env.DATABASE_URL?.split("?")[0].endsWith("_test")) throw new Error("Dedicated _test database required");
after(() => db.$disconnect());

test("collection time migration backfills evidence, preserves updatedAt, and timestamps new records", async () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL }); await client.connect();
  try {
    await client.query('BEGIN');
    // Temporary relations shadow real tables only on this connection.
    await client.query(`CREATE TEMP TABLE "Collection" ("id" text, "userId" text, "seasonId" text, "updatedAt" timestamp(3));
      CREATE TEMP TABLE "TimelineEvent" ("userId" text, "seasonId" text, "createdAt" timestamp(3), kind text);
      INSERT INTO "Collection" VALUES ('with-event','u','s','2026-12-02'),('without-event','u','s2','2026-12-01');
      INSERT INTO "TimelineEvent" VALUES ('u','s','2026-11-15','COLLECTION'),('u','s','2026-11-20','COLLECTION'),('other','s','2020-01-01','COLLECTION');`);
    await client.query(await readFile(new URL("../../prisma/migrations/20261203000300_collection_time/migration.sql", import.meta.url), "utf8"));
    const { rows } = await client.query('SELECT *, "collectedAt"::text AS stamp FROM "Collection" ORDER BY id');
    assert.equal(rows[0].collectedAtSource, "activity-backfill"); assert.match(rows[0].stamp, /^2026-11-15/);
    assert.equal(rows[1].collectedAtSource, "updated-backfill"); assert.match(rows[1].stamp, /^2026-12-01/);
    await client.query(`INSERT INTO "Collection" (id,"userId","seasonId","updatedAt") VALUES ('new','u','s3',NOW())`);
    const fresh = (await client.query(`SELECT "collectedAtSource", "collectedAt" IS NOT NULL AS valid FROM "Collection" WHERE id='new'`)).rows[0];
    assert.equal(fresh.collectedAtSource, "created"); assert.equal(fresh.valid, true);
  } finally { await client.query('ROLLBACK'); await client.end(); }
});

test("download API isolates private collections, preserves long IDs and fixed time across edits and implicit collection", async () => {
  const suffix = randomUUID(), created = new Date("2026-11-01T00:00:00Z");
  const sourceBase = 7800000000000000000n + BigInt("0x" + suffix.replaceAll("-", "").slice(0, 12));
  const user = await db.user.create({ data: { username: `dl_${suffix.slice(0, 8)}`, email: `dl_${suffix}@example.test`, passwordHash: "unused", verifiedAt: new Date() } });
  const other = await db.user.create({ data: { username: `other_${suffix.slice(0, 8)}`, email: `other_${suffix}@example.test`, passwordHash: "unused" } });
  const series = await db.series.create({ data: { title: "下载接口测试", normalizedTitle: suffix } });
  try {
    const season = await db.season.create({ data: { seriesId: series.id, sourceId: String(sourceBase), title: "仅本人可见", episodeCount: 2 } });
    await db.episode.createMany({ data: [1, 2].map(number => ({ seasonId: season.id, sourceId: String(sourceBase + BigInt(10 + number)), number })) });
    await db.collection.create({ data: { userId: user.id, seasonId: season.id, private: true, collectedAt: created } });
    const second = await db.season.create({ data: { seriesId: series.id, sourceId: String(sourceBase + 1n), title: "第二部", episodeCount: 1 } });
    await db.collection.create({ data: { userId: user.id, seasonId: second.id, collectedAt: created } });
    const own = await newSession(user.id), foreign = await newSession(other.id);
    const get = (path: string, token?: string, query = "") => GET(new NextRequest(`http://localhost/api/download/${path}${query}`, {
      headers: token ? { Cookie: `hongumi_session=${token}` } : {},
    }), { params: Promise.resolve({ path: [path] }) });
    assert.equal((await get("collections")).status, 401);
    const me = await (await get("me", own.token)).json(); assert.equal(me.id, user.id); assert.equal(me.passwordHash, undefined);
    assert.equal((await (await get("collections", foreign.token)).json()).items.length, 0);
    assert.equal((await get("episodes", foreign.token, "?seasonId=" + season.id)).status, 404);
    const episodes = await (await get("episodes", own.token, "?seasonId=" + season.id)).json();
    assert.equal(episodes.sourceId, String(sourceBase)); assert.equal(episodes.episodes[0].vid, String(sourceBase + 11n));
    assert.deepEqual(episodes.episodes.map((ep: { number: number }) => ep.number), [1, 2]);
    const first = await (await get("collections", own.token, "?limit=1")).json(); assert.equal(first.items.length, 1); assert.ok(first.nextCursor);
    const next = await (await get("collections", own.token, "?limit=1&cursor=" + encodeURIComponent(first.nextCursor))).json();
    assert.equal(next.items.length, 1); assert.notEqual(next.items[0].id, first.items[0].id); assert.equal(next.nextCursor, null);
    const all = await (await get("collections", own.token)).json();
    assert.equal(all.items.find((i: { seasonId: string }) => i.seasonId === season.id).sourceId, season.sourceId);
    assert.equal(all.items[0].rating, undefined); assert.equal(all.items[0].comment, undefined);
    await execute("collection.status", { seasonId: season.id, status: "DONE" }, user);
    const collection = await db.collection.findUniqueOrThrow({ where: { userId_seasonId: { userId: user.id, seasonId: season.id } } });
    assert.equal(collection.collectedAt.toISOString(), created.toISOString()); assert.ok(collection.updatedAt > created);
    assert.equal((await get("collections", own.token, "?cursor=invalid")).status, 400);
    const third = await db.season.create({ data: { seriesId: series.id, sourceId: 'implicit-' + suffix, title: "隐式收藏" } });
    const ep = await db.episode.create({ data: { seasonId: third.id, sourceId: 'ep-' + suffix, number: 1 } });
    await execute("progress", { episodeId: ep.id, watched: true }, user);
    const implicit = await db.collection.findUniqueOrThrow({ where: { userId_seasonId: { userId: user.id, seasonId: third.id } } });
    assert.equal(implicit.collectedAtSource, "created"); assert.ok(implicit.collectedAt > created);
    await execute("collection.remove", { seasonId: season.id }, user);
    assert.equal((await get("episodes", own.token, "?seasonId=" + season.id)).status, 404);
    await execute("collection.status", { seasonId: season.id, status: "WISH" }, user);
    const recreated = await db.collection.findUniqueOrThrow({ where: { userId_seasonId: { userId: user.id, seasonId: season.id } } });
    assert.ok(recreated.collectedAt > collection.collectedAt);
  } finally {
    await db.user.deleteMany({ where: { id: { in: [user.id, other.id] } } });
    await db.series.delete({ where: { id: series.id } });
  }
});
