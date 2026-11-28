import { z } from "zod";
import { parseSeason, normalize } from "./rules";
export type SourceSeason = {
  sourceId: string;
  title: string;
  producer: string;
  cover: string;
  episodeCount: number;
  summary: string;
};
export type SourceDetail = SourceSeason & {
  status: string;
  metadata: object;
  episodes: {
    sourceId: string;
    number: number;
    title: string;
    duration: number;
  }[];
};
let cachedKey = "";
const sourceId = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w-]+$/);
const string = (v: unknown) => (typeof v === "string" ? v : "");
const integer = (v: unknown) =>
  Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : 0;
export function sourceItem(raw: Record<string, unknown>): SourceSeason {
  // Never accept a JSON number as an ID: upstream IDs can exceed JS safe integer precision.
  return {
    sourceId: sourceId.parse(raw.series_id),
    title: z.string().min(1).parse(raw.title),
    producer: string(raw.copyright),
    cover: safeImage(string(raw.cover)),
    episodeCount: integer(raw.episode_cnt),
    summary: string(raw.abstract),
  };
}
export function safeImage(value: string) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" ? u.href : "";
  } catch {
    return "";
  }
}
async function request(
  path: string,
  params: Record<string, string> = {},
): Promise<Record<string, unknown>> {
  const base = process.env.HONGGUO_URL || "http://127.0.0.1:8000";
  try {
    if (!cachedKey && !process.env.HONGGUO_API_KEY) {
      const keyResponse = await fetch(new URL("/api-key", base), {
        signal: AbortSignal.timeout(10000),
        cache: "no-store",
      });
      if (!keyResponse.ok) throw new Error("内部接口密钥获取失败");
      cachedKey = z
        .string()
        .min(1)
        .parse((await keyResponse.json()).api_key);
    }
    const url = new URL(path, base);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    const res = await fetch(url, {
      headers: { "x-api-key": process.env.HONGGUO_API_KEY || cachedKey },
      cache: "no-store",
      signal: AbortSignal.timeout(60000),
    });
    if (res.status === 401 || res.status === 403) cachedKey = "";
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || typeof data !== "object" || data.error || data.ok === false)
      throw new Error("上游返回错误");
    return data;
  } catch (e) {
    throw new Error(
      `红果数据服务暂不可用：${e instanceof Error ? e.message : "连接失败"}`,
    );
  }
}
export async function searchSource(q: string, offset = 0) {
  const data = await request("/search", {
    q,
    offset: String(offset),
    limit: "20",
  });
  if (!Array.isArray(data.results)) throw new Error("红果搜索响应格式异常");
  return {
    items: data.results.map(sourceItem),
    hasMore: data.has_more === true,
    nextOffset: integer(data.next_offset),
  };
}
export async function detailSource(id: string): Promise<SourceDetail> {
  sourceId.parse(id);
  const data = await request("/episodes", { series_id: id });
  const meta = z.record(z.string(), z.unknown()).parse(data.meta);
  if (!Array.isArray(data.episodes)) throw new Error("红果分集响应格式异常");
  const item = sourceItem(meta);
  if (item.sourceId !== id) throw new Error("红果条目 ID 不一致");
  const episodes = data.episodes.map((ep: Record<string, unknown>) => ({
    sourceId: sourceId.parse(ep.vid),
    number: z.number().int().positive().parse(integer(ep.index)),
    title: string(ep.title),
    duration: integer(ep.duration),
  }));
  if (
    episodes.length < item.episodeCount ||
    episodes.length === 0 ||
    new Set(episodes.map((e) => e.number)).size !== episodes.length ||
    new Set(episodes.map((e) => e.sourceId)).size !== episodes.length ||
    episodes.some((e, i) => e.number !== i + 1)
  )
    throw new Error(
      `分集不完整或编号重复：返回 ${episodes.length} 集 / 标称 ${item.episodeCount} 集`,
    );
  return {
    ...item,
    episodeCount: item.episodeCount || episodes.length,
    episodes,
    status: string(meta.status),
    metadata: {
      tags: meta.tags,
      category: meta.category,
      celebrities: meta.celebrities,
      degraded: meta.degraded,
    },
  };
}
export async function resolveShare(text: string) {
  const data = await request("/share/resolve", { text });
  return sourceId.parse(data.series_id);
}
export async function seasonCandidates(
  item: SourceSeason,
  knownNumbers: number[] = [],
) {
  // Hongguo search mixes matches with an effectively unbounded recommendation tail.
  // Use bounded, targeted candidate searches instead of pretending this is a full catalogue.
  // /seasons suppresses errors, so independent direct searches must also succeed.
  const base = parseSeason(item.title).base;
  const next = Math.max(1, ...knownNumbers, parseSeason(item.title).number) + 1;
  const [related, broad, exactSeason, exactPart] = await Promise.all([
    request("/seasons", {
      series_id: item.sourceId,
      title: item.title,
      any: "1",
    }),
    searchSource(base),
    searchSource(`${base}第${next}季`),
    searchSource(`${base}第${next}部`),
  ]);
  if (!Array.isArray(related.seasons))
    throw new Error("红果关联季度响应格式异常");
  const map = new Map<string, SourceSeason>();
  const normalizedBase = normalize(base);
  const include = (x: SourceSeason) => {
    const title = normalize(x.title);
    if (
      x.sourceId !== item.sourceId &&
      (title.includes(normalizedBase) ||
        (title.length >= 4 && normalizedBase.includes(title)))
    )
      map.set(x.sourceId, x);
  };
  [
    ...related.seasons.map(sourceItem),
    ...broad.items,
    ...exactSeason.items,
    ...exactPart.items,
  ].forEach(include);
  // Read at most two continuation pages, stopping once a page yields no new relevant match.
  let page = broad;
  for (let n = 0; page.hasMore && n < 2; n++) {
    if (page.nextOffset <= 0) throw new Error("季度搜索分页游标异常");
    const size = map.size;
    const previousOffset = page.nextOffset;
    page = await searchSource(base, previousOffset);
    if (page.hasMore && page.nextOffset <= previousOffset)
      throw new Error("季度搜索分页游标没有前进");
    page.items.forEach(include);
    if (map.size === size) break;
  }
  return [...map.values()];
}
