import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
const sid = "7694138516845890585";
function setup(
  override: Record<string, unknown> = {},
  status = 200,
  response?: Record<string, unknown>,
  checkResponse = (_raw: unknown) => {},
  fallback?: {
    html: string; search: object; shareStatus?: number;
    general: object; generalStatus?: number; dramaStatus?: number;
    officialHtml?: string; officialStatus?: number;
  },
) {
  let calls = 0,
    devices = 0;
  const module = { exports: {} as { read: (id: string) => Promise<any> } };
  class Risk extends Error {
    safeResponse?: unknown;
  }
  const video = {
    series_id: sid,
    series_title: "完整分集测试",
    episode_cnt: 2,
    video_list: [
      { vid: "7694138516845890601", vid_index: 1 },
      { vid: "7694138516845890602", vid_index: 2 },
    ],
    ...override,
  };
  runInNewContext(
    readFileSync(
      new URL("../upstream/metadata-detail.cjs", import.meta.url),
      "utf8",
    ),
    {
      module,
      exports: module.exports,
      Buffer,
      require: (path: string) => {
        if (path === "./hongumi-search.cjs")
          return createRequire(import.meta.url)("../upstream/metadata-search.cjs");
        if (path === "./playback-device")
          return {
            getPlaybackDevice: async (options?: unknown) => {
              assert.equal(options, undefined);
              devices++;
              return {
                device_id: "123456789012345",
                iid: "123456789012346",
                cdid: "12345678-1234-1234-1234-123456789012",
              };
            },
          };
        if (path === "../core/pure-sign")
          return {
            signPlaybackV5: (base: string, params: Record<string, string>) => {
              if (base.endsWith("/search/tab/v")) {
                assert.equal(params.query, "同名剧");
                assert.equal(params.offset, "0");
                assert.equal(params.tab_type, calls === 2 ? "29" : undefined);
              }
              return { url: base, headers: { "x-medusa": "fixture" } };
            },
          };
        if (path === "../core/safeguards")
          return {
            throttle: () => ({ wait: async () => {} }),
            cacheKey: (...parts: string[]) => parts.join(":"),
            cacheGet: () => null,
            cacheSet: () => {},
            ApiError: Error,
            RiskControlError: Risk,
            AuthExpiredError: Error,
            checkResponse,
          };
        if (path === "../util/http")
          return {
            send: async (request: any) => {
              calls++;
              assert.equal(request.followRedirect, false);
              assert.ok(!Object.keys(request.headers).some(k => /cookie|token/i.test(k)));
              if (fallback && calls > 1) {
                assert.equal(request.method, "GET");
                if (calls === 2) {
                  assert.equal(request.url, "https://novelquickapp.com/hongguo/ug/pages/video-animation-share?video_id=" + sid);
                  return { status: fallback.shareStatus ?? 200, text: () => fallback.html };
                }
                if (calls === 5) {
                  assert.equal(request.url, "https://hongguoduanju.com/player/" + sid);
                  return { status: fallback.officialStatus ?? 200, text: () => fallback.officialHtml ?? "" };
                }
                assert.equal(request.url, "https://reading.snssdk.com/reading/bookapi/search/tab/v");
                if (calls === 3)
                  return { status: fallback.dramaStatus ?? 200, text: () => JSON.stringify(fallback.search) };
                assert.equal(calls, 4);
                return { status: fallback.generalStatus ?? 200, text: () => JSON.stringify(fallback.general) };
              }
              assert.equal(
                request.url,
                "https://reading.snssdk.com/novel/player/video_detail/v1/",
              );
              assert.equal(request.method, "POST");
              assert.deepEqual(JSON.parse(request.body.toString()), { series_id: sid });
              if (fallback) return { status, text: () => "  " };
              return {
                status,
                text: () =>
                  JSON.stringify(
                    response || {
                      code: 0,
                      data: { video_data: video },
                    },
                  ).replace(
                    '"vid":"7694138516845890601"',
                    '"vid":7694138516845890601',
                  ),
              };
            },
          };
        throw Error(path);
      },
    },
  );
  return { read: module.exports.read, counts: () => ({ calls, devices }) };
}
test("公开完整分集只访问资料接口，长 ID 无损且同剧在途请求复用", async () => {
  const adapter = setup();
  const [a, b] = await Promise.all([adapter.read(sid), adapter.read(sid)]);
  assert.equal(a, b);
  assert.equal(a.video_list[0].vid, "7694138516845890601");
  assert.equal(a.video_list.length, 2);
  assert.deepEqual(adapter.counts(), { calls: 1, devices: 1 });
});
test("拒绝预览、错剧、重复编号或分集 ID；允许完整但无序的来源列表", async () => {
  await assert.rejects(() => setup({ episode_cnt: 120 }).read(sid), /完整分集/);
  await assert.rejects(
    () => setup({ series_id: "7694138516845890586" }).read(sid),
    /身份/,
  );
  await assert.rejects(
    () =>
      setup({
        video_list: [
          { vid: "7694138516845890601", vid_index: 1 },
          { vid: "7694138516845890601", vid_index: 2 },
        ],
      }).read(sid),
    /分集身份/,
  );
  await assert.rejects(
    () =>
      setup({
        video_list: [
          { vid: "7694138516845890601", vid_index: 1 },
          { vid: "7694138516845890602", vid_index: 1 },
        ],
      }).read(sid),
    /分集身份/,
  );
  const rows = await setup({
    video_list: [
      { vid: "7694138516845890602", vid_index: 2 },
      { vid: "7694138516845890601", vid_index: 1 },
    ],
  }).read(sid);
  assert.equal(rows.video_list.length, 2);
});
test("公开资料限流立即拒绝，不能轮换身份或自动多打请求", async () => {
  const adapter = setup({}, 429);
  await assert.rejects(() => adapter.read(sid), /限流/);
  assert.deepEqual(adapter.counts(), { calls: 1, devices: 1 });
  await assert.rejects(() => adapter.read(sid), /限流/);
  assert.deepEqual(adapter.counts(), { calls: 1, devices: 1 });
  await assert.rejects(
    () => adapter.read("https://evil.example/"),
    /Invalid source ID/,
  );
  assert.deepEqual(adapter.counts(), { calls: 1, devices: 1 });
});

test("明确的下架码 101001 输出 UNAVAILABLE，未知业务码和网络错误不伪装下架", async () => {
  const gone = setup({}, 200, { code: 101001, message: "该剧集已下架" });
  await assert.rejects(
    () => gone.read(sid),
    (error: any) =>
      error.safeResponse?.metadata_error === "UNAVAILABLE" &&
      error.message === "已下架，无法收录",
  );
  assert.deepEqual(gone.counts(), { calls: 1, devices: 1 });
  await assert.rejects(
    () => setup({}, 200, { code: 99999, message: "unknown" }).read(sid),
    (error: any) =>
      !error.safeResponse?.metadata_error && /业务拒绝/.test(error.message),
  );
  await assert.rejects(
    () => setup({}, 502).read(sid),
    (error: any) =>
      !error.safeResponse?.metadata_error && /HTTP 502/.test(error.message),
  );
  const risk = new Error("风险响应优先");
  await assert.rejects(
    () =>
      setup({}, 200, { code: 101001 }, () => {
        throw risk;
      }).read(sid),
    (error) => error === risk,
  );
});

test("剧集分类独立翻页，不等待凑满十条，保留长 ID 和服务端游标", async () => {
  const cache = new Map<string, unknown>();
  const calls: Record<string, string>[] = [];
  const api = {} as { search: (q: string, offset: number) => Promise<any> };
  const row = { series_id: sid, title: "剧集测试", episode_cnt: 120 };
  const tab = {
    tab_type: 29, next_offset: 10, has_more: true,
    passback: "opaque", search_id: "search-id",
    data: [
      { book_id: "7670452458404989976", title: "小说" },
      { video_data: [row, row, { ...row, series_id: undefined, vid: sid }] },
    ],
  };
  const response = {
    code: 0,
    search_tabs: [{ tab_type: 11, data: [] }, tab],
  };
  const modules: Record<string, unknown> = {
    "./hongumi-search.cjs": createRequire(import.meta.url)("../upstream/metadata-search.cjs"),
    "./playback-device": { getPlaybackDevice: async () => ({}) },
    "../core/pure-sign": {
      signPlaybackV5(url: string, params: Record<string, string>) {
        calls.push(params);
        return { url, headers: {} };
      },
    },
    "../core/safeguards": {
      cacheKey: (...parts: string[]) => parts.join(":"),
      cacheGet: (key: string) => cache.get(key),
      cacheSet: (key: string, value: unknown) => cache.set(key, value),
      throttle: () => ({ wait: async () => {} }),
      checkResponse() {},
      RiskControlError: class extends Error {},
    },
    "../util/http": {
      async send(request: any) {
        assert.equal(request.url, "https://reading.snssdk.com/reading/bookapi/search/tab/v");
        assert.equal(request.method, "GET");
        assert.equal(request.followRedirect, false);
        return { status: 200, text: () => JSON.stringify(response).replaceAll('"' + sid + '"', sid) };
      },
    },
  };
  runInNewContext(readFileSync(new URL("../upstream/metadata-detail.cjs", import.meta.url), "utf8"), {
    exports: api, require: (path: string) => modules[path], Buffer,
  });
  const [page, duplicate] = await Promise.all([api.search("剧集测试", 0), api.search("剧集测试", 0)]);
  assert.equal(page, duplicate);
  assert.equal(page, await api.search("剧集测试", 0));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tab_type, "29");
  assert.equal(page.results.length, 1);
  assert.equal(page.results[0].series_id, sid);
  assert.equal(page.next_offset, 10);
  assert.equal(page.has_more, true);
  assert.ok(!JSON.stringify(page).includes("opaque"));
  assert.equal(await api.search("不同剧名", 10), null);
  await assert.rejects(api.search("剧集测试", 10), /游标/);
  assert.equal(calls[1].passback, "opaque");
  assert.equal(calls[1].search_id, "search-id");
  assert.equal(calls[1].offset, "10");
  tab.has_more = false;
  assert.equal((await api.search("剧集测试", 10)).has_more, false);
});

const first = "7694138516845890601", second = "7694138516845890602";
function emptyDetail(options: {
  ids?: readonly string[]; firstVid?: string; seriesId?: string; outerId?: string;
  searchCount?: number; shareCount?: number; shareStatus?: number; missing?: boolean;
  generalVideos?: object[]; generalStatus?: number; dramaStatus?: number;
  officialHtml?: string; officialStatus?: number;
} = {}) {
  const page = {
    BaseResp: { StatusCode: 0 },
    series_data: { title: "同名剧", serial_count: options.shareCount ?? 2, play_url: "must-not-leak" },
    chapter_ids: options.ids ?? [first, second],
  };
  const search = {
    code: 0, search_tabs: [{ tab_type: 29, data: [{ video_data: [
      { series_id: "7694138516845890586", title: "同名剧", episode_cnt: 2 },
      { series_id: options.outerId, video_detail: {
        series_id_str: options.seriesId ?? sid, series_title: "同名剧",
        episode_cnt: options.searchCount ?? 2, first_vid: options.firstVid ?? first,
      } },
    ] }] }],
  };
  const args = JSON.stringify([null, 0, page]).replaceAll('"', "&quot;");
  return setup({}, 200, undefined, undefined, {
    html: options.missing ? "<html></html>" : `<div data-fn-args="${args}"></div>`,
    search, shareStatus: options.shareStatus, dramaStatus: options.dramaStatus,
    generalStatus: options.generalStatus,
    officialHtml: options.officialHtml, officialStatus: options.officialStatus,
    general: {
      code: 0, search_tabs: [{ tab_type: 11, data: [
        { book_id: sid, book_data: { title: "同名剧" } },
        { book_id: "117", cell_data: [{ video_data: options.generalVideos ?? [] }] },
      ] }],
    },
  });
}
test("详情空正文时核对分享页和剧集搜索，保留完整长 ID，不带入其他页面字段", async () => {
  const client = emptyDetail();
  const [a,b] = await Promise.all([client.read(sid), client.read(sid)]);
  assert.equal(a, b);
  assert.equal(a.series_id, sid);
  assert.deepEqual(Array.from(a.video_list, (e: any) => [e.vid, e.vid_index]), [[first, 1], [second, 2]]);
  assert.ok(!JSON.stringify(a).includes("must-not-leak"));
  assert.deepEqual(client.counts(), { calls: 3, devices: 2 });
});

const otherSeason = "7694138516845890587";
const generalVideo = {
  series_id: sid, title: "同名剧", vid: second,
  video_detail: { series_id_str: sid, first_vid: first, episode_cnt: 2 },
};
test("标称集数与列表不一致时，两个搜索分类均确认后按实际分集返回", async () => {
  for (const [shareCount, count] of [[164, 163], [187, 181], [175, 181]]) {
    const ids = Array.from({ length: count }, (_, i) => String(BigInt(first) + BigInt(i)));
    const client = emptyDetail({
      ids, shareCount, searchCount: count,
      generalVideos: [{
        ...generalVideo, video_detail: { ...generalVideo.video_detail, episode_cnt: count },
      }],
    });
    const detail = await client.read(sid);
    assert.equal(detail.episode_cnt, count);
    assert.deepEqual(Array.from(detail.video_list, (ep: any) => [ep.vid, ep.vid_index]),
      ids.map((id, i) => [id, i + 1]));
    assert.equal(client.counts().calls, 4);
  }
});
test("集数不一致时拒绝单方确认、错首集和重复 ID，区分缺少搜索结果与明确冲突", async () => {
  const cases: [Parameters<typeof emptyDetail>[0], number, string, string][] = [
    [{ shareCount: 0 }, 2, "INCOMPLETE", "INVALID_SHARE"],
    [{ shareCount: 10001 }, 2, "INCOMPLETE", "INVALID_SHARE"],
    [{ ids: [] }, 2, "INCOMPLETE", "INVALID_SHARE"],
    [{ ids: [first, first] }, 2, "INCOMPLETE", "DUPLICATE_ID"],
    [{ seriesId: otherSeason }, 3, "INCOMPLETE", "DRAMA_MISS"],
    [{ seriesId: otherSeason, outerId: sid }, 3, "MISMATCH", "SEARCH_ID"],
    [{ firstVid: second }, 3, "MISMATCH", "FIRST_CONFLICT"],
    [{ searchCount: 3 }, 3, "INCOMPLETE", "COUNT_CONFLICT"],
    [{ generalVideos: [] }, 4, "MISMATCH", "GENERAL_MISS"],
    [{ shareCount: 2, seriesId: otherSeason, generalVideos: [] }, 5, "MISMATCH", "SEARCH_MISS"],
    [{ generalVideos: [{ ...generalVideo, video_detail: { first_vid: second, episode_cnt: 2 } }] }, 4, "MISMATCH", "FIRST_CONFLICT"],
    [{ generalVideos: [{ ...generalVideo, video_detail: { ...generalVideo.video_detail, series_id: otherSeason } }] }, 4, "MISMATCH", "SEARCH_ID"],
  ];
  for (const [options, calls, code, reason] of cases) {
    const client = emptyDetail({ shareCount: 8, generalVideos: [generalVideo], ...options });
    await assert.rejects(client.read(sid), (e: any) =>
      e.safeResponse?.metadata_error === code && e.safeResponse.metadata_check?.reason === reason);
    assert.equal(client.counts().calls, calls);
  }
});
test("集数冲突返回受限的各来源计数，不传递页面原文", async () => {
  const client = emptyDetail({
    shareCount: 8, generalVideos: [{ ...generalVideo,
      video_detail: { ...generalVideo.video_detail, episode_cnt: 3 } }],
  });
  await assert.rejects(client.read(sid), (e: any) => {
    assert.deepEqual(JSON.parse(JSON.stringify(e.safeResponse)), {
      metadata_error: "INCOMPLETE",
      metadata_check: { reason: "COUNT_CONFLICT", declared: 8, listed: 2, drama: 2, general: 3 },
    });
    return true;
  });
});
test("分类未命中时仅补查一次综合搜索，按作品和首集 ID 核实同名剧", async () => {
  const client = emptyDetail({
    seriesId: otherSeason,
    generalVideos: [
      { series_id: otherSeason, title: "同名剧", episode_cnt: 2 },
      generalVideo,
    ],
  });
  const [a, b] = await Promise.all([client.read(sid), client.read(sid)]);
  assert.equal(a, b);
  assert.equal(a.series_id, sid);
  assert.equal(a.episode_cnt, 2);
  assert.deepEqual(Array.from(a.video_list, (ep: any) => ep.vid), [first, second]);
  assert.deepEqual(client.counts(), { calls: 4, devices: 3 });
});
test("综合搜索拒绝同名错剧、内外 ID 冲突、首集缺失或不符及集数冲突", async () => {
  for (const [video, code] of [
    [{ ...generalVideo, series_id: otherSeason }, "MISMATCH"],
    [{ ...generalVideo, video_detail: { ...generalVideo.video_detail, series_id_str: otherSeason } }, "MISMATCH"],
    [{ ...generalVideo, vid: first, video_detail: { episode_cnt: 2 } }, "MISMATCH"],
    [{ ...generalVideo, video_detail: { episode_cnt: 2, first_vid: second } }, "MISMATCH"],
    [{ ...generalVideo, video_detail: { episode_cnt: 3, first_vid: first } }, "INCOMPLETE"],
  ] as const) {
    const client = emptyDetail({ seriesId: otherSeason, generalVideos: [video] });
    await assert.rejects(client.read(sid), (e: any) => e.safeResponse?.metadata_error === code);
    assert.equal(client.counts().calls, 4);
  }
});
test("分类已有冲突或限流时不再补查，综合搜索限流触发冷却", async () => {
  for (const options of [{ firstVid: second }, { searchCount: 3 }, { dramaStatus: 429 }]) {
    const client = emptyDetail({ ...options, generalVideos: [generalVideo] });
    await assert.rejects(client.read(sid), /首集|集数|限流/);
    assert.equal(client.counts().calls, 3);
  }
  const client = emptyDetail({ seriesId: otherSeason, generalStatus: 429 });
  await assert.rejects(client.read(sid), /限流/);
  await assert.rejects(client.read(sid), /限流/);
  assert.equal(client.counts().calls, 4);
});
test("补查拒绝错剧、错首集、预览列表、重复分集和集数冲突，空页不标为下架", async () => {
  for (const [options, code] of [
    [{ seriesId: "7694138516845890587" }, "MISMATCH"],
    [{ firstVid: second }, "MISMATCH"],
    [{ ids: [first] }, "INCOMPLETE"],
    [{ ids: [first, first] }, "INCOMPLETE"],
    [{ ids: [first, "preview"] }, "INCOMPLETE"],
    [{ searchCount: 3 }, "INCOMPLETE"],
    [{ missing: true }, "EMPTY"],
  ] as const) {
    await assert.rejects(emptyDetail(options).read(sid),
      (e: any) => e.safeResponse?.metadata_error === code);
  }
  const limited = emptyDetail({ shareStatus: 429 });
  await assert.rejects(limited.read(sid), /限流/);
  await assert.rejects(limited.read(sid), /限流/);
  assert.equal(limited.counts().calls, 2);
});

function officialHtml(id = sid, firstVid = first, count = 2) {
  const payload = { loaderData: { "player_(series_id)/page": {
    series_id: sid,
    seriesDetail: { series_id: id, episode_cnt: count, vid_list: ["preview-key"] },
    accessibleEpisodeTargets: { "preview-key": firstVid },
    comment: '}; " { must-not-leak',
  } } };
  return `<script>window._ROUTER_DATA = ${JSON.stringify(payload)}; throw Error("not executed");</script>`;
}
test("两个搜索均未命中时按原作品 ID 核验官网，仅按分享页完整列表编号", async () => {
  const client = emptyDetail({ seriesId: otherSeason, officialHtml: officialHtml() });
  const row = await client.read(sid);
  assert.equal(row.series_id, sid);
  assert.deepEqual(Array.from(row.video_list, (ep: any) => ep.vid), [first, second]);
  assert.doesNotMatch(JSON.stringify(row), /preview-key|must-not-leak/);
  assert.equal(client.counts().calls, 5);
});
test("官网身份、首集或集数冲突不能入库，官网缺少证据时保留搜索重试", async () => {
  for (const [html, reason] of [
    [officialHtml(otherSeason), "OFFICIAL_ID"],
    [officialHtml(sid, second), "OFFICIAL_FIRST"],
    [officialHtml(sid, first, 3), "OFFICIAL_COUNT"],
    [officialHtml(sid, ""), "SEARCH_MISS"],
    ["<script>window._ROUTER_DATA={bad}</script>", "SEARCH_MISS"],
  ]) {
    const client = emptyDetail({ seriesId: otherSeason, officialHtml: html });
    await assert.rejects(client.read(sid), (e: any) =>
      e.safeResponse.metadata_check.reason === reason);
  }
  for (const officialStatus of [302, 404, 503]) {
    const client = emptyDetail({ seriesId: otherSeason, officialStatus, officialHtml: officialHtml() });
    await assert.rejects(client.read(sid), (e: any) =>
      e.safeResponse.metadata_check.reason === "SEARCH_MISS");
  }
  const limited = emptyDetail({ seriesId: otherSeason, officialStatus: 429 });
  await assert.rejects(limited.read(sid), /限流/);
  await assert.rejects(limited.read(sid), /限流/);
  assert.equal(limited.counts().calls, 5);
});
