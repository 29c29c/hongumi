import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { searchQueries } from "../src/lib/search-plan";
import { searchSource, seasonCandidates } from "../src/lib/upstream";
const { searchItems, sameSeasonTitle } = createRequire(import.meta.url)("../upstream/metadata-search.cjs");
const base = "携娃恋爱之冤家路不窄";
const heart = "心跳比我更早认出你之雾港余温";
const row = (id: string, title: string) => ({ series_id: id, title, episode_cnt: 70, copyright: "制作方" });

test("系列卡片展开每个视频，使用字符串 series_id，跳过分组 ID、小说和损坏卡片", () => {
  const parse = (cell: any) => {
    const v = cell.video_data?.[0];
    return v?.episode_cnt ? { id: cell.book_id, title: cell.search_high_light.title.text } : null;
  };
  const card = { book_id: "117", lynx_data: JSON.stringify({ cell_data: [
    { video_data: [{ series_id: "7670452458404989976", title: base, episode_cnt: 70 },
      { series_id: "7683180679403670590", title: `${base}第二季`, episode_cnt: 126 }] },
    { book_id: "7531800554352167961", book_data: { title: "小说" } },
    { video_data: [{ series_id: 7670452458404989976, title: "精度已丢失", episode_cnt: 70 }] },
    { lynx_data: "{" },
  ] }) };
  assert.deepEqual(searchItems(card, parse), [
    { id: "7670452458404989976", title: base },
    { id: "7683180679403670590", title: `${base}第二季` },
  ]);
});

test("分享标题兜底允许省略第一季，禁止把第一季模糊匹配为第三季", () => {
  const parse = (s: string) => {
    const m = /^(.*)第([一二三])季$/.exec(s);
    return m ? { base: m[1], season: "一二三".indexOf(m[2]) + 1 } : { base: s, season: 1 };
  };
  const normalize = (s: string) => s.replace(/\s/g, "");
  assert.equal(sameSeasonTitle(`${base}第一季`, base, parse, normalize), true);
  assert.equal(sameSeasonTitle(base, `${base}第三季`, parse, normalize), false);
  assert.equal(sameSeasonTitle(`${base}第二季`, `${base}第三季`, parse, normalize), false);
});

test("搜索计划包含无季号、前两季、上一季、下一季及主副标题，限制请求数量", () => {
  const queries = searchQueries(`${base}第三季`);
  for (const q of [base, `${base}第一季`, `${base}第二季`, `${base}第四季`]) assert.ok(queries.includes(q));
  assert.ok(searchQueries(`${base}第一季`).includes(base));
  assert.ok(searchQueries(heart).includes("雾港余温"));
  assert.ok(searchQueries(heart).includes("心跳比我更早认出你"));
  assert.ok(searchQueries(`${base}第九十九季`).length <= 20);
});

test("搜索恢复无锚点长标题、只有续季的基础名与第一季别名；部分失败保留命中和原始分页", async () => {
  const original = globalThis.fetch;
  const oldKey = process.env.HONGGUO_API_KEY;
  process.env.HONGGUO_API_KEY = "test-search";
  const seen: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const q = url.searchParams.get("q") || "";
    if (url.pathname === "/season-identity") return Response.json({}, { status: 404 });
    if (url.pathname === "/seasons") return Response.json({ seasons: [] });
    seen.push(q);
    if (q.endsWith("第1季")) return Response.json({}, { status: 502 });
    const results = q === base || q === `${base}第一季` ? [row("7704137681386605630", `${base}第三季`)]
      : q === `${base}第` ? [row("7670452458404989976", base), row("7683180679403670590", `${base}第二季`)]
      : q === "雾港余温" ? [row("7687554845137456190", heart), row("7624430941284338712", "雾港余温")]
      : [row("unrelated", "其他推荐")];
    return Response.json({ results, has_more: q === heart, next_offset: 20 });
  };
  try {
    for (const q of [base, `${base}第一季`]) {
      const result = await searchSource(q);
      assert.deepEqual(result.items.filter(x => x.title.startsWith(base)).map(x => x.title), [base, `${base}第二季`, `${base}第三季`]);
      assert.match(result.warning, /部分补查失败/);
    }
    const result = await searchSource(heart);
    assert.equal(result.items[0].title, heart);
    assert.ok(!result.items.some(x => x.title === "雾港余温"));
    assert.equal(result.nextOffset, 20);
    assert.equal(result.hasMore, true);
    seen.length = 0;
    await searchSource(heart, 20);
    assert.deepEqual(seen, [heart]);
    const candidates = await seasonCandidates({ sourceId: "7704137681386605630", title: `${base}第三季`, producer: "制作方", cover: "", summary: "", episodeCount: 126 });
    assert.ok(candidates.some(x => x.sourceId === "7670452458404989976"));
  } finally {
    globalThis.fetch = original;
    if (oldKey === undefined) delete process.env.HONGGUO_API_KEY; else process.env.HONGGUO_API_KEY = oldKey;
  }
});

test("完整系列卡片只补查下一季，避免每次搜索遍历所有变体", async () => {
  const original = globalThis.fetch, oldKey = process.env.HONGGUO_API_KEY;
  process.env.HONGGUO_API_KEY = "test-search";
  const seen: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const q = url.searchParams.get("q") || "";
    seen.push(q);
    return Response.json({ results: q === base ? [row("first", base), row("second", `${base}第二季`), row("third", `${base}第三季`)] : [], has_more: false, next_offset: 20 });
  };
  try {
    assert.equal((await searchSource(base)).items.length, 3);
    assert.deepEqual(seen, [base, `${base}4`]);
  } finally {
    globalThis.fetch = original;
    if (oldKey === undefined) delete process.env.HONGGUO_API_KEY; else process.env.HONGGUO_API_KEY = oldKey;
  }
});
