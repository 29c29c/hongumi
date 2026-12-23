import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { searchQueries } from "../src/lib/search-plan";
import { searchSource } from "../src/lib/upstream";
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


const video = (id: string, title: string, count = 70) => ({ video_data: { series_id: id, series_title: title, episode_cnt: count, series_cover: "https://example.com/cover.jpg" } });
async function withSearchMock(name: string, handler: typeof fetch, run: () => Promise<void>) {
  const original = globalThis.fetch, oldKey = process.env.HONGGUO_API_KEY, oldWeb = process.env.HONGGUO_WEB_URL;
  process.env.HONGGUO_API_KEY = "test-search";
  process.env.HONGGUO_WEB_URL = `http://${name}.test`;
  globalThis.fetch = handler;
  try { await run(); } finally {
    globalThis.fetch = original;
    if (oldKey === undefined) delete process.env.HONGGUO_API_KEY; else process.env.HONGGUO_API_KEY = oldKey;
    if (oldWeb === undefined) delete process.env.HONGGUO_WEB_URL; else process.env.HONGGUO_WEB_URL = oldWeb;
  }
}

test("当前官网 JSON 接口找回完整剧名、基础名及第一季，不调用慢速 App 或季度身份", async () => {
  const seen: URL[] = [];
  await withSearchMock("official-results", async (input, init) => {
    const u = new URL(String(input)); seen.push(u);
    assert.equal(u.pathname, "/api/search/result");
    const headers = init?.headers as Record<string, string>;
    assert.match(headers["User-Agent"], /AppleWebKit.*Chrome\/\d+.*Safari/);
    assert.equal(headers.Accept, "application/json, text/plain, */*");
    assert.equal(headers["Accept-Language"], "zh-CN,zh;q=0.9");
    const q = u.searchParams.get("query");
    const searchList = q === heart ? [video("7687554845137456190", heart, 164), video("7691987778397015064", `${heart}第二季`, 141), video("7698942523556776985", `${heart}第三季`, 213), video("7710652745941797913", `${heart}番外`, 48)]
      : [video("7670452458404989976", base), video("7683180679403670590", `${base}第二季`), video("7704137681386605630", `${base}第三季`)];
    return Response.json({ searchList, hasMore: true, nextOffset: 10 });
  }, async () => {
    assert.equal((await searchSource(heart)).items.length, 4);
    assert.equal((await searchSource(base)).items[0].sourceId, "7670452458404989976");
    assert.equal((await searchSource(`${base}第一季`)).items[0].sourceId, "7670452458404989976");
    assert.equal(seen.length, 3); // the base variant reuses the short cache
  });
});

test("官网只回推荐时有限拆词恢复长标题，保留原始分页；续页不混用来源", async () => {
  const seen: URL[] = [];
  await withSearchMock("official-recovery", async (input) => {
    const u = new URL(String(input)); seen.push(u);
    if (u.pathname === "/search") return Response.json({ results: [row("other", "App推荐")], has_more: true, next_offset: 10 });
    assert.equal(u.pathname, "/api/search/result");
    const q = u.searchParams.get("query");
    return Response.json({ searchList: q === "雾港余温" ? [video("7687554845137456190", heart), video("7624430941284338712", "雾港余温")]
      : [video("7000000000000000001", "其他推荐")], hasMore: true, nextOffset: u.searchParams.get("page") === "2" ? 20 : 10 });
  }, async () => {
    const result = await searchSource(heart);
    assert.equal(result.items[0].title, heart);
    assert.ok(!result.items.some(x => x.title === "雾港余温"));
    assert.equal(result.provider, "web"); assert.equal(result.nextOffset, 10);
    assert.ok(seen.length <= 4);
    seen.length = 0;
    await searchSource(heart, 10, "web");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].searchParams.get("page"), "2");
  });
});

test("官网故障退回 App，提示降级，旧 App 续页保持原游标", async () => {
  const seen: URL[] = [];
  await withSearchMock("official-unavailable", async (input) => {
    const u = new URL(String(input)); seen.push(u);
    if (u.pathname === "/api/search/result") return Response.json({ code: "search_rejected" }, { status: 403 });
    assert.equal(u.pathname, "/search");
    return Response.json({ results: [row("7704137681386605630", `${base}第三季`)], has_more: true, next_offset: 10 });
  }, async () => {
    const result = await searchSource(base);
    assert.equal(result.provider, "app"); assert.equal(result.items[0].title, `${base}第三季`);
    assert.match(result.warning, /部分来源/);
    assert.equal(seen.at(-1)?.searchParams.get("limit"), "10");
    seen.length = 0;
    await searchSource(base, 20);
    assert.equal(seen.length, 1); assert.equal(seen[0].searchParams.get("offset"), "20");
  });
});

test("官网排除人物/小说与数值 ID，失效游标不可静默切换来源", async () => {
  await withSearchMock("official-validation", async (input) => {
    const u = new URL(String(input));
    assert.equal(u.pathname, "/api/search/result");
    return Response.json({ searchList: [video("7687554845137456190", heart), video(7687554845137456190 as unknown as string, "精度丢失"), { name: "演员" }], hasMore: true, nextOffset: u.searchParams.has("page") ? 10 : 10 });
  }, async () => {
    assert.equal((await searchSource(heart)).items.length, 1);
    await assert.rejects(searchSource(heart, 10, "web"), /游标/);
  });
});

test("官网与 App 均无匹配时明确标识推荐；搜索不触发季度发现", async () => {
  await withSearchMock("only-recommendations", async (input) => {
    const u = new URL(String(input));
    if (u.pathname === "/api/search/result") return Response.json({ searchList: [], hasMore: false, nextOffset: 10 });
    assert.equal(u.pathname, "/search");
    return Response.json({ results: [row("other", "其他推荐")], has_more: false, next_offset: 10 });
  }, async () => { assert.match((await searchSource(heart)).warning, /推荐结果/); });
});

test("原查询失败但拆词命中时，不把补查关键词的分页游标用于原查询", async () => {
  for (const appAvailable of [true, false]) {
    await withSearchMock(`recovery-cursor-${appAvailable}`, async (input) => {
      const u = new URL(String(input));
      if (u.pathname === "/search") {
        if (!appAvailable) throw new Error("App unavailable");
        return Response.json({ results: [], has_more: true, next_offset: 20 });
      }
      if (u.searchParams.get("query") === heart) throw new Error("Original unavailable");
      return Response.json({ searchList: [video("7687554845137456190", heart)], hasMore: true, nextOffset: 10 });
    }, async () => {
      const result = await searchSource(heart);
      assert.equal(result.items[0].title, heart);
      assert.equal(result.provider, appAvailable ? "app" : "web");
      assert.equal(result.hasMore, appAvailable);
      assert.equal(result.nextOffset, appAvailable ? 20 : 0);
    });
  }
});

test("App 补查无响应时在搜索总预算内结束并保留官网结果", async () => {
  await withSearchMock("search-deadline", async (input, init) => {
    const u = new URL(String(input));
    if (u.pathname === "/api/search/result") return Response.json({ searchList: [video("7000000000000000001", "其他推荐")], hasMore: false, nextOffset: 10 });
    return new Promise((_resolve, reject) => {
      const signal = init?.signal;
      assert.ok(signal);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  }, async () => {
    const start = Date.now();
    // Keep the event loop alive: AbortSignal.timeout's timer is unreferenced.
    const keepAlive = setInterval(() => {}, 1000);
    try {
      const result = await searchSource(heart);
      assert.ok(Date.now() - start < 8000);
      assert.match(result.warning, /推荐结果/);
      assert.equal(result.items.length, 1);
    } finally { clearInterval(keepAlive); }
  });
});

test("官网 444 后暂停拆词和重复请求，未收录的剧集使用独立游标翻页", async () => {
  const seen: URL[] = [];
  await withSearchMock("denied-drama", async input => {
    const url = new URL(String(input));
    seen.push(url);
    if (url.pathname === "/api/search/result") return new Response("", { status: 444 });
    assert.equal(url.searchParams.get("tab"), "drama");
    const first = url.searchParams.get("offset") === "0";
    return Response.json({
      tab: "drama", has_more: first, next_offset: first ? 10 : 0,
      results: [first ? row("7687554845137456190", heart) : row("7691987778397015064", heart + "第二季")],
    });
  }, async () => {
    const first = await searchSource(heart);
    assert.equal(first.provider, "drama");
    assert.equal(first.items[0].title, heart);
    assert.equal(first.nextOffset, 10);
    const second = await searchSource(heart, first.nextOffset, first.provider);
    assert.equal(second.items[0].title, heart + "第二季");
    await searchSource(base);
    assert.deepEqual(seen.map(u => u.pathname), ["/api/search/result", "/search", "/search", "/search"]);
    assert.equal(seen[2].searchParams.get("offset"), "10");
  });
});

test("剧集分类空缺可回退综合搜索，限流、授权失败或续页过期不再发请求", async () => {
  const tabs: (string | null)[] = [];
  await withSearchMock("drama-fallback", async input => {
    const url = new URL(String(input));
    if (url.pathname === "/api/search/result") return new Response("", { status: 444 });
    const tab = url.searchParams.get("tab");
    tabs.push(tab);
    if (!tab) return Response.json({ results: [row("7670452458404989976", base)] });
    const status = Number(url.searchParams.get("q"));
    if (status === 502) return Response.json({ safe_response: { device_id_rejected: true } }, { status });
    if (status) return new Response("", { status });
    return Response.json({ tab, results: [] });
  }, async () => {
    assert.equal((await searchSource(base)).provider, "app");
    assert.deepEqual(tabs, ["drama", null]);
    await assert.rejects(searchSource("502"), /限流/);
    await assert.rejects(searchSource("401"), /401/);
    await assert.rejects(searchSource("410", 10, "drama"), /过期/);
    assert.deepEqual(tabs.slice(2), ["drama", "drama", "drama"]);
  });
});
