"use strict";
// Public metadata only: no account cookie, playback models, media or device rotation.
const Device = require("./playback-device");
const Sign = require("../core/pure-sign");
const Http = require("../util/http");
const Safeguards = require("../core/safeguards");
const DETAIL = "https://reading.snssdk.com/novel/player/video_detail/v1/";
const SEARCH = "https://reading.snssdk.com/reading/bookapi/search/tab/v";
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
function invalid(code, message) {
  const error = new Safeguards.ApiError(message);
  error.safeResponse = { metadata_error: code };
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
  if (!text || text.length > 12 * 1024 * 1024)
    throw invalid("FORMAT", "公开资料接口返回空响应或超过大小限制");
  // Preserve numeric 64-bit IDs without touching digits inside JSON strings.
  const raw = JSON.parse(
    text.replace(
      /("(?:[^"\\]|\\.)*")|(-?\d{16,})(?=\s*[,}\]])/g,
      (all, quoted, n) => quoted || '"' + n + '"',
    ),
  );
  Safeguards.checkResponse(raw);
  return raw;
}
async function detail(sid) {
  const raw = await request(DETAIL, {}, Buffer.from(JSON.stringify({ series_id: sid })));
  // Verified public metadata response: HTTP 200, code 101001, "该剧集已下架".
  // Keep risk/auth checks above this classification; unknown errors still fail.
  if (Number(raw.code) === 101001)
    throw invalid("UNAVAILABLE", "已下架，无法收录");
  if (Number(raw.code) !== 0) throw new Error("公开资料接口业务拒绝");
  const vd = raw.data && raw.data.video_data;
  if (
    !vd ||
    String(vd.series_id) !== sid ||
    typeof vd.series_title !== "string" ||
    !vd.series_title.trim()
  )
    throw invalid("MISMATCH", "公开资料接口作品身份或格式不匹配");
  const count = Number(vd.episode_cnt);
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 10000 ||
    !Array.isArray(vd.video_list) ||
    vd.video_list.length !== count
  )
    throw invalid("INCOMPLETE", "公开资料接口未返回完整分集");
  const vids = new Set(),
    numbers = new Set();
  for (let i = 0; i < vd.video_list.length; i++) {
    const ep = vd.video_list[i];
    if (
      !ep ||
      typeof ep.vid !== "string" ||
      !/^\d{8,30}$/.test(ep.vid) ||
      vids.has(ep.vid) ||
      !Number.isSafeInteger(Number(ep.vid_index)) ||
      Number(ep.vid_index) < 1 ||
      Number(ep.vid_index) > count ||
      numbers.has(Number(ep.vid_index))
    )
      throw invalid("FORMAT", "公开资料接口分集身份、编号或顺序异常");
    vids.add(ep.vid);
    numbers.add(Number(ep.vid_index));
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
exports.search = async function (query, offset) {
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
};
