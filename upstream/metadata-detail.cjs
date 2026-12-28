"use strict";
// Public metadata only: no account cookie, playback models, media or device rotation.
const Device = require("./playback-device");
const Sign = require("../core/pure-sign");
const Http = require("../util/http");
const Safeguards = require("../core/safeguards");
const DETAIL = "https://reading.snssdk.com/novel/player/video_detail/v1/";
const SEARCH = "https://reading.snssdk.com/reading/bookapi/search/tab/v";
const SHARE = "https://novelquickapp.com/hongguo/ug/pages/video-animation-share";
const pending = new Map();
let blockedUntil = 0,
  lastRisk = null;
const BASE = {
  aid: "8662",
  app_name: "novelread",
  version_code: "73932",
  version_name: "7.3.9.32",
  manifest_version_code: "73932",
  update_version_code: "73932",
  pv_player: "73932",
  device_platform: "android",
  device_type: "PGT-AN10",
  device_brand: "HONOR",
  os: "android",
  os_version: "12",
  os_api: "32",
  channel: "vivo_8662_64",
  resolution: "1080*1920",
  dpi: "480",
  language: "zh",
  ac: "wifi",
};
function invalid(code, message, reason, counts = {}) {
  const error = new Safeguards.ApiError(message);
  error.safeResponse = { metadata_error: code };
  if (reason) {
    const check = { reason };
    for (const [key, value] of Object.entries(counts))
      if (Number.isSafeInteger(value) && value >= 0 && value <= 10000) check[key] = value;
    error.safeResponse.metadata_check = check;
  }
  return error;
}
async function request(endpoint, params, body) {
  const identity = await Device.getPlaybackDevice();
  await Safeguards.throttle().wait();
  if (lastRisk && Date.now() < blockedUntil) throw lastRisk;
  const now = Date.now();
  const signed = Sign.signPlaybackV5(
    endpoint,
    { ...BASE, ...identity, ...params, ts: String(Math.floor(now / 1000)) },
    body,
    now,
  );
  const response = await Http.send({
    url: signed.url,
    method: body ? "POST" : "GET",
    body,
    timeoutMs: endpoint === SEARCH ? 4500 : 15000,
    followRedirect: false,
    headers: {
      ...signed.headers,
      "User-Agent":
        "com.phoenix.read/73932 (Linux; U; Android 12; zh_CN_#Hans; PGT-AN10; Build/V417IR;tt-ok/3.12.13.20)",
      Accept: "application/json",
      lc: "101",
      "passport-sdk-version": "50561",
    },
  });
  const text = responseText(response);
  if (!text.trim() && endpoint === DETAIL) return null;
  if (!text.trim()) throw invalid("EMPTY", "公开资料接口返回空响应");
  let raw;
  try {
    raw = parseJson(text);
  } catch {
    throw invalid("FORMAT", "公开资料接口未返回有效 JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw invalid("FORMAT", "公开资料接口返回格式异常");
  Safeguards.checkResponse(raw);
  if (raw.Code != null)
    Safeguards.checkResponse({ code: Number(raw.Code), message: raw.Message });
  return raw;
}
function responseText(response) {
  if (response.status === 429) {
    const error = new Safeguards.RiskControlError(
      "公开资料接口限流，请冷却后重试",
    );
    const retry = String(response.headers?.["retry-after"] || "");
    const retryMs = /^\d+$/.test(retry)
      ? Number(retry) * 1000
      : Math.max(0, Date.parse(retry) - Date.now());
    error.retryAfterMs = Number.isFinite(retryMs) ? retryMs : 0;
    error.safeResponse = { known_risk_code: true };
    throw error;
  }
  if ([401, 403, 444].includes(response.status))
    throw new Safeguards.AuthExpiredError(
      "公开资料接口拒绝访问，请检查数据服务环境",
    );
  if (response.status !== 200)
    throw new Error("公开资料接口 HTTP " + response.status);
  const text = response.text();
  if (text.length > 12 * 1024 * 1024)
    throw invalid("FORMAT", "公开资料接口超过大小限制");
  return text;
}
function parseJson(text) {
  // Preserve numeric 64-bit IDs without touching digits inside JSON strings.
  return JSON.parse(
    text.replace(
      /("(?:[^"\\]|\\.)*")|(-?\d{16,})(?=\s*[,}\]])/g,
      (all, quoted, n) => quoted || '"' + n + '"',
    ),
  );
}

// Only an empty HTTP 200 warrants a second source. The public share page
// supplies ordered numeric chapter IDs, but often omits the series ID.
// Verify the series ID, first episode and count independently via search.
async function shareDetail(sid) {
  await Safeguards.throttle().wait();
  if (lastRisk && Date.now() < blockedUntil) throw lastRisk;
  const html = responseText(await Http.send({
    url: SHARE + "?video_id=" + sid,
    method: "GET",
    headers: { Accept: "text/html" },
    timeoutMs: 8000,
    followRedirect: false,
  }));
  for (const [, attr] of html.matchAll(/data-fn-args="([^"]*)"/g)) {
    let data;
    try {
      const args = parseJson(attr.replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
      if (!Array.isArray(args)) continue;
      data = args[2];
    } catch { continue; }
    const series = data?.series_data;
    const ids = data?.chapter_ids;
    if (!series && !ids) continue;
    if (series?.series_id != null && series.series_id !== sid)
      throw invalid("MISMATCH", "分享页作品身份不匹配", "SHARE_ID");
    if (data.BaseResp) {
      const { StatusCode: code, StatusMessage: message } = data.BaseResp;
      Safeguards.checkResponse({ code: Number(code), message });
      if (Number(code) === 101001 && message === "该剧集已下架")
        throw invalid("UNAVAILABLE", "已下架，无法收录");
      if (Number(code) !== 0) throw new Error("公开分享资料业务拒绝");
    }
    const title = typeof series?.title === "string" ? series.title.trim() : "";
    const declared = Number(series?.serial_count);
    const count = Array.isArray(ids) ? ids.length : 0;
    const counts = { declared, listed: count };
    if (!title || title.length > 120 || !Number.isSafeInteger(declared) ||
        declared < 1 || declared > 10000 || count < 1 || count > 10000)
      throw invalid("INCOMPLETE", "分享页分集不完整", "INVALID_SHARE", counts);
    if (ids.some(id => typeof id !== "string" || !/^\d{8,30}$/.test(id)))
      throw invalid("INCOMPLETE", "分享页分集 ID 无效", "INVALID_ID", counts);
    const unique = new Set(ids).size;
    if (unique !== count)
      throw invalid("INCOMPLETE", "分享页分集 ID 重复", "DUPLICATE_ID", { ...counts, unique });
    const match = await verifyChapters(title, sid, ids[0], counts);
    return {
      series_id: match.series_id,
      series_title: match.title,
      series_status: match.series_status,
      series_intro: match.abstract || series.series_intro,
      series_cover: match.cover || series.series_cover,
      copyright: match.copyright,
      cover_tag_info_list: series.category_list,
      episode_cnt: count,
      video_list: ids.map((vid, i) => ({ vid, vid_index: i + 1 })),
    };
  }
  throw invalid("EMPTY", "详情为空，分享页未提供可核对的分集");
}

async function verifyChapters(title, sid, firstId, counts) {
  const page = await search(title, 0);
  const drama = page.results.find(row => row.series_id === sid || row.conflicting_ids?.includes(sid));
  const needsBoth = counts.declared !== counts.listed;
  function verify(row, tab) {
    counts[tab] = row.episode_cnt;
    if (row.series_id !== sid || row.conflicting_ids)
      throw invalid("MISMATCH", "搜索作品身份冲突", "SEARCH_ID", counts);
    if (!row.first_vid || row.first_vid !== firstId)
      throw invalid("MISMATCH", "公开资料无法确认首集身份",
        row.first_vid ? "FIRST_CONFLICT" : "FIRST_MISSING", counts);
    if (row.episode_cnt !== counts.listed)
      throw invalid("INCOMPLETE", "分享页与搜索结果的集数不一致", "COUNT_CONFLICT", counts);
  }

  // Whenever the share page disagrees with itself, require both tabs.
  // A missing target can be transient. Never retry a conflicting identity.
  if (drama) {
    verify(drama, "drama");
    if (!needsBoth) return drama;
  } else if (needsBoth) {
    throw invalid("INCOMPLETE", "剧集分类未命中", "DRAMA_MISS", counts);
  }
  const general = await generalSearchMatch(title, sid);
  if (general) {
    verify(general, "general");
    return drama ?? general;
  }
  if (needsBoth)
    throw invalid("MISMATCH", "综合搜索未命中", "GENERAL_MISS", counts);
  // A title search may omit every season. Verify the original ID directly
  // only when neither tab has a match and the share list agrees with its count.
  const official = await officialMatch(sid, title, firstId, counts);
  if (!official)
    throw invalid("MISMATCH", "搜索和官网均未能核实作品", "SEARCH_MISS", counts);
  return official;
}

// Extract just the first serialized object. The script also contains JS
// after the JSON, and quoted titles or comments can contain braces.
function officialPage(html) {
  const marker = /\b_ROUTER_DATA\s*=\s*(?=\{)/.exec(html);
  if (!marker) return null;
  const start = marker.index + marker[0].length;
  let depth = 0, quoted = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (quoted && c === "\\") { i++; continue; }
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === "{") depth++;
    if (c === "}" && --depth === 0) {
      try {
        return parseJson(html.slice(start, i + 1))?.loaderData?.["player_(series_id)/page"];
      } catch { return null; }
    }
  }
  return null;
}

async function officialMatch(sid, title, firstId, counts) {
  await Safeguards.throttle().wait();
  if (lastRisk && Date.now() < blockedUntil) throw lastRisk;
  // The optional website can be unavailable even when the App APIs work.
  // Keep this item's delayed retry instead of failing the entire batch.
  let response;
  try {
    response = await Http.send({
      url: "https://hongguoduanju.com/player/" + sid,
      method: "GET", headers: { Accept: "text/html" },
      timeoutMs: 6000, followRedirect: false,
    });
  } catch (error) {
    if (error instanceof Safeguards.RiskControlError ||
        error instanceof Safeguards.AuthExpiredError) throw error;
    return null;
  }
  if (response.status === 404 || response.status >= 500 ||
      (response.status >= 300 && response.status < 400)) return null;
  const page = officialPage(responseText(response));
  const series = page?.seriesDetail;
  if (!series?.series_id || !page.series_id) return null;
  if (series.series_id !== sid || page.series_id !== sid)
    throw invalid("MISMATCH", "官网作品身份冲突", "OFFICIAL_ID", counts);
  const count = Number(series.episode_cnt);
  if (!Number.isSafeInteger(count) || count < 1 || count > 10000) return null;
  counts.official = count;
  if (count !== counts.listed)
    throw invalid("INCOMPLETE", "官网集数不一致", "OFFICIAL_COUNT", counts);
  // The website only exposes a preview. Never substitute it for chapter_ids.
  const key = Array.isArray(series.vid_list) && series.vid_list[0];
  const first = typeof key === "string" && page.accessibleEpisodeTargets?.[key];
  if (typeof first !== "string" || !/^\d{8,30}$/.test(first)) return null;
  if (first !== firstId)
    throw invalid("MISMATCH", "官网首集身份冲突", "OFFICIAL_FIRST", counts);
  return {
    series_id: sid, title, episode_cnt: count, first_vid: first,
    series_status: series.series_episode_info?.series_status,
  };
}

async function generalSearchMatch(query, sid) {
  const raw = await request(SEARCH, {
    query, tab_name: "feed", search_source: "1", offset: "0",
    count: "10", use_correct: "true",
  }, null);
  return require("./hongumi-search.cjs").generalSearchMatch(raw, sid);
}

async function detail(sid) {
  const raw = await request(DETAIL, {}, Buffer.from(JSON.stringify({ series_id: sid })));
  const vd = raw === null ? await shareDetail(sid) : appDetail(raw);
  return validateDetail(sid, vd);
}
function appDetail(raw) {
  // Verified public metadata response: HTTP 200, code 101001, "该剧集已下架".
  // Keep risk/auth checks above this classification; unknown errors still fail.
  if (Number(raw.code) === 101001)
    throw invalid("UNAVAILABLE", "已下架，无法收录");
  if (Number(raw.code) !== 0) throw new Error("公开资料接口业务拒绝");
  return raw.data && raw.data.video_data;
}
function validateDetail(sid, vd) {
  if (!vd || typeof vd.series_title !== "string" || !vd.series_title.trim())
    throw invalid("FORMAT", "公开资料接口未返回有效作品", "INVALID_DETAIL");
  if (String(vd.series_id) !== sid)
    throw invalid("MISMATCH", "公开资料接口作品身份不匹配", "DETAIL_ID");
  const count = Number(vd.episode_cnt);
  const counts = { detail: count, listed: vd.video_list?.length };
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 10000 ||
    !Array.isArray(vd.video_list) ||
    vd.video_list.length !== count
  )
    throw invalid("INCOMPLETE", "公开资料接口未返回完整分集", "DETAIL_COUNT", counts);
  const vids = new Set(),
    numbers = new Set();
  for (let i = 0; i < vd.video_list.length; i++) {
    const ep = vd.video_list[i];
    if (typeof ep?.vid !== "string" || !/^\d{8,30}$/.test(ep.vid))
      throw invalid("FORMAT", "公开资料接口分集身份无效", "INVALID_ID", counts);
    if (vids.has(ep.vid))
      throw invalid("FORMAT", "公开资料接口分集身份重复", "DUPLICATE_ID", counts);
    const index = Number(ep.vid_index);
    if (!Number.isSafeInteger(index) || index < 1 || index > count || numbers.has(index))
      throw invalid("FORMAT", "公开资料接口分集身份或编号异常",
        numbers.has(index) ? "DUPLICATE_INDEX" : "INVALID_INDEX", counts);
    vids.add(ep.vid);
    numbers.add(index);
  }
  return vd;
}
function shared(key, load) {
  if (lastRisk && Date.now() < blockedUntil) return Promise.reject(lastRisk);
  let work = pending.get(key);
  if (!work) {
    work = load().catch((error) => {
      if (error instanceof Safeguards.RiskControlError) {
        lastRisk = error;
        blockedUntil =
          Date.now() + Math.max(1800000, Number(error.retryAfterMs) || 0);
      }
      throw error;
    });
    pending.set(key, work);
    void work.finally(() => pending.delete(key)).catch(() => {});
  }
  return work;
}
exports.read = function (sid) {
  if (typeof sid !== "string" || !/^\d{8,24}$/.test(sid))
    return Promise.reject(new Error("Invalid source ID"));
  return shared(sid, () => detail(sid));
};

// The drama tab returns a complete upstream page even when it has fewer
// than ten rows. Keep its opaque continuation on the server.
async function search(query, offset) {
  const cursorKey = (n) => Safeguards.cacheKey("drama-cursor", n, query);
  const cursor = offset ? Safeguards.cacheGet(cursorKey(offset)) : {};
  if (!cursor) return null;
  const key = Safeguards.cacheKey("drama-page", JSON.stringify([query, offset, cursor]));
  const cached = Safeguards.cacheGet(key);
  if (cached) return cached;
  return shared(key, async () => {
    const raw = await request(SEARCH, {
      query, offset: String(offset), count: "0", tab_type: "29", tab_name: "feed",
      search_source: "1", use_correct: "false", use_lynx: "false",
      user_is_login: "0", bookshelf_search_plan: "4", bookstore_tab: "16",
      is_first_enter_search: String(offset === 0), ...cursor,
    }, null);
    const { page, next } = require("./hongumi-search.cjs").parseDramaTab(raw, offset);
    if (page.has_more) Safeguards.cacheSet(cursorKey(page.next_offset), next, 600);
    if (page.results.length) Safeguards.cacheSet(key, page, 30);
    return page;
  });
}
exports.search = search;
