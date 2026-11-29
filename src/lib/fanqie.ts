import { signRequest } from "./fanqie-sign.mjs";
import { normaliseTags } from "./tags";
import { fanqieId, losslessJson, officialRelations } from "./fanqie-rules";
import { safeImage } from "./upstream";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const count = (v: unknown) =>
  Number.isSafeInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 2147483647
    ? Number(v)
    : 0;
export function appParams(extra: Record<string, string> = {}) {
  return new URLSearchParams({
    iid: process.env.FANQIE_INSTALL_ID || "2187355326270644",
    device_id: process.env.FANQIE_DEVICE_ID || "2187355326004404",
    aid: "1967",
    ac: "wifi",
    channel: "43536163a",
    app_name: "novelapp",
    version_code: "70132",
    version_name: "7.0.1.32",
    device_platform: "android",
    os: "android",
    ssmix: "a",
    os_version: "10",
    device_type: "P30",
    device_brand: "realme",
    update_version_code: "70132",
    manifest_version_code: "70132",
    pv_player: "70132",
    ...extra,
  });
}
let nextRequestAt = 0;
let queue = Promise.resolve();
let cooldownUntil = 0;
const cache = new Map<string, { expires: number; value: any }>();
const pending = new Map<string, Promise<any>>();
export function invalidateNovelCache(sourceId: string) {
  for (const key of cache.keys()) {
    const u = new URL(key);
    if (
      u.searchParams.get("book_id") === sourceId ||
      u.searchParams.get("bookId") === sourceId ||
      u.pathname === `/page/${sourceId}`
    )
      cache.delete(key);
  }
}
async function request(url: string, signed = false) {
  const hit = cache.get(url);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (pending.has(url)) return pending.get(url);
  if (pending.size >= 32) throw new Error("番茄请求队列繁忙，请稍后重试");
  const task = queue.then(async () => {
    if (cooldownUntil > Date.now()) throw new Error("番茄接口限流，请稍后重试");
    const wait = Math.max(0, nextRequestAt - Date.now());
    if (wait) await new Promise((r) => setTimeout(r, wait));
    nextRequestAt = Date.now() + 500;
    const response = await fetch(url, {
      headers: {
        "User-Agent": signed ? "com.dragon.read" : "Mozilla/5.0",
        Referer: "https://fanqienovel.com/",
        ...(signed ? signRequest(url) : {}),
      },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 429) {
      cooldownUntil = Date.now() + 60000;
      throw new Error("番茄接口限流，已暂停请求一分钟");
    }
    if (!response.ok) throw new Error(`番茄接口 HTTP ${response.status}`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("番茄响应为空");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 8000000) {
          await reader.cancel();
          throw new Error("番茄响应过大");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (!text) throw new Error("番茄返回空响应，签名或匿名设备可能已失效");
    const value = url.includes("/page/") ? pageData(text) : losslessJson(text);
    if (!url.includes("/page/") && value.code !== 0)
      throw new Error(`番茄接口拒绝请求：${str(value.message) || value.code}`);
    if (cache.size >= 100) cache.delete(cache.keys().next().value!);
    cache.set(url, { expires: Date.now() + 300000, value });
    return value;
  });
  queue = task.then(
    () => {},
    () => {},
  );
  pending.set(url, task);
  try {
    return await task;
  } finally {
    pending.delete(url);
  }
}
function pageData(html: string) {
  const marker = "window.__INITIAL_STATE__=";
  const start = html.indexOf(marker);
  if (start < 0) throw new Error("番茄作品页格式变化或需要验证");
  const text = html.slice(start + marker.length).trimStart();
  let depth = 0,
    quoted = false,
    escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      if (--depth === 0) return losslessJson(text.slice(0, i + 1)).page;
    }
  }
  throw new Error("番茄作品页数据不完整");
}
export async function appDetail(sourceId: string) {
  fanqieId.parse(sourceId);
  const json = await request(
    `https://reading.snssdk.com/reading/bookapi/detail/v/?${appParams({ book_id: sourceId })}`,
    true,
  );
  const data = json.data;
  if (!data || data.book_id !== sourceId || !str(data.book_name))
    throw new Error("番茄作品身份不匹配或数据缺失");
  return data;
}
export async function searchNovels(q: string, offset = 0) {
  const json = await request(
    `https://novel.snssdk.com/api/novel/channel/homepage/search/search/v1/?${new URLSearchParams({ aid: "1967", q, offset: String(offset) })}`,
  );
  if (!Array.isArray(json.data?.ret_data)) throw new Error("番茄搜索格式异常");
  const items: {
    sourceId: string;
    title: string;
    author: string;
    summary: string;
    cover: string;
  }[] = json.data.ret_data
    .filter((v: any) => String(v.genre) === "0")
    .map((v: any) => ({
      sourceId: fanqieId.parse(v.book_id),
      title: str(v.title || v.book_name),
      author: str(v.author),
      summary: str(v.abstract),
      cover: safeImage(str(v.thumb_url)),
    }));
  const hasMore = [true, 1, "1"].includes(json.data.has_more),
    nextOffset = count(json.data.offset);
  if (hasMore && nextOffset <= offset) throw new Error("番茄搜索游标未前进");
  return { items, hasMore, nextOffset };
}
export async function novelDetail(sourceId: string) {
  const [app, page, directory] = await Promise.all([
    appDetail(sourceId),
    request(`https://fanqienovel.com/page/${fanqieId.parse(sourceId)}`),
    request(
      `https://fanqienovel.com/api/reader/directory/detail?bookId=${fanqieId.parse(sourceId)}`,
    ),
  ]);
  if (String(app.genre) !== "0" || String(page?.bookId) !== sourceId)
    throw new Error("该作品不是小说或官网身份不匹配");
  const volumes = directory.data?.chapterListWithVolume;
  if (!Array.isArray(volumes)) throw new Error("番茄目录格式变化");
  const chapters = volumes
    .flatMap((v: any[], i: number) => {
      if (!Array.isArray(v)) throw new Error("番茄分卷格式异常");
      return v.map((c) => ({
        sourceId: fanqieId.parse(c.itemId),
        title: str(c.title),
        volume: str(directory.data.volumeNameList?.[i]) || str(c.volume_name),
      }));
    })
    .map((c: any, i: number) => ({ ...c, number: i + 1 }));
  if (
    !chapters.length ||
    chapters.length < count(page.chapterTotal) ||
    new Set(chapters.map((c) => c.sourceId)).size !== chapters.length
  )
    throw new Error("番茄目录不完整或章节 ID 重复");
  return {
    sourceId,
    title: str(page.bookName) || str(app.book_name),
    author: str(page.authorName || page.author),
    tags: normaliseTags(
      page.categoryV2,
      page.category,
      page.tags,
      app.category_v2,
      app.category,
      app.tags,
    ),
    summary: str(page.abstract),
    cover: safeImage(str(page.thumbUrl)),
    wordCount: count(page.wordNumber),
    chapterCount: chapters.length,
    sourceStatus: String(page.creationStatus) === "0" ? "已完结" : "连载中",
    latestChapter: str(page.lastChapterTitle),
    chapters,
    related: officialRelations(app.related_bookids, ["203", "205"]),
  };
}
export async function mappedDramas(sourceId: string) {
  const json = await request(
    `https://api5-normal-sinfonlineb.fqnovel.com/reading/reader/video/timepoint/?${appParams({ book_id: fanqieId.parse(sourceId), req_type: "2", version_code: "72432", version_name: "7.2.4.32", manifest_version_code: "72432", update_version_code: "72432", pv_player: "72432" })}`,
    true,
  );
  if (json.data === null) return [];
  const map = json.data?.NovelToVideoMap;
  if (!map || typeof map !== "object" || Array.isArray(map))
    throw new Error("番茄章节改编映射格式异常");
  const ids = new Set<string>();
  for (const rows of Object.values(map)) {
    if (!Array.isArray(rows)) throw new Error("番茄章节映射列表异常");
    for (const row of rows) ids.add(fanqieId.parse(row.series_id));
  }
  return [...ids];
}
