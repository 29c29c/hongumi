import type { SourceSeason } from "./upstream";

export type WebSearchPage = {
  items: SourceSeason[];
  hasMore: boolean;
  nextOffset: number;
};
const cache = new Map<string, { expires: number; page: WebSearchPage }>();
const pending = new Map<string, Promise<WebSearchPage>>();
let denied: { origin: string; until: number; status: number } | undefined;

// The current official site renders a client shell; its searchList comes from
// this JSON endpoint, not from /search/{query}'s HTML.
export async function searchOfficialPage(query: string, offset: number, signal: AbortSignal): Promise<WebSearchPage> {
  if (offset % 10 !== 0) throw new Error("官网搜索分页位置无效");
  const base = process.env.HONGGUO_WEB_URL || "https://hongguoduanju.com";
  const url = new URL("/api/search/result", base);
  url.searchParams.set("query", query);
  if (offset) url.searchParams.set("page", String(offset / 10 + 1));
  const key = url.href;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.page;
  if (denied?.origin === url.origin && denied.until > Date.now())
    throw new Error(`官网搜索 HTTP ${denied.status}`);
  let work = pending.get(key);
  if (!work) {
    work = (async () => {
      const response = await fetch(url, {
        // Some official edge nodes reject the abbreviated request headers.
        // Keep ordinary browser content negotiation consistent across regions.
        headers: {
          "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Referer: "https://hongguoduanju.com/search/",
          Accept: "application/json, text/plain, */*",
          "Accept-Language": "zh-CN,zh;q=0.9",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(2500),
      });
      if (!response.ok) {
        // Do not send keyword variants to an endpoint refusing requests.
        if ([401, 403, 429, 444].includes(response.status)) {
          const retry = response.headers.get("retry-after") || "";
          const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
          denied = { origin: url.origin, until: Math.max(Date.now() + 60000, until || 0), status: response.status };
        }
        throw new Error(`官网搜索 HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!Array.isArray(data.searchList)) throw new Error("官网搜索响应格式异常");
      const items = new Map<string, SourceSeason>();
      for (const cell of data.searchList) {
        const video = cell?.video_data;
        // Actor/novel cards and rounded numeric IDs are not drama results.
        if (!video || typeof video.series_id !== "string" || !/^\d{8,24}$/.test(video.series_id) ||
          typeof video.series_title !== "string" || !video.series_title || !Number.isInteger(video.episode_cnt) || video.episode_cnt <= 0) continue;
        const cover = typeof video.series_cover === "string" && video.series_cover.startsWith("https://") ? video.series_cover : "";
        items.set(video.series_id, {
          sourceId: video.series_id, title: video.series_title, cover,
          episodeCount: video.episode_cnt,
          producer: typeof video.copyright === "string" ? video.copyright : "",
          summary: typeof video.series_intro === "string" ? video.series_intro : "",
        });
      }
      const nextOffset = data.nextOffset;
      if (data.hasMore === true && (!Number.isSafeInteger(nextOffset) || nextOffset <= offset || nextOffset % 10 !== 0))
        throw new Error("官网搜索分页游标异常");
      const page = { items: [...items.values()], hasMore: data.hasMore === true, nextOffset: Number.isSafeInteger(nextOffset) ? nextOffset : offset + 10 };
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      // Short TTL: don't freeze the upstream's occasional incomplete results.
      cache.set(key, { expires: Date.now() + 30000, page });
      return page;
    })();
    pending.set(key, work);
    void work.finally(() => pending.delete(key)).catch(() => {});
  }
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
