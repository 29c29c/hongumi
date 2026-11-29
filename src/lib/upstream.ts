import { z } from "zod";
import { searchQueries, titleRelevance } from "./search-plan";
import {
  parseSeason,
  normalize,
  relationBase,
  type OfficialIdentity,
} from "./rules";
export type SourceSeason = {
  identity?: OfficialIdentity;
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
export async function searchSourcePage(q: string, offset = 0) {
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
  const identity = await sourceIdentity(id);
  return {
    ...item,
    identity,
    episodeCount: item.episodeCount || episodes.length,
    episodes,
    status: string(meta.status),
    metadata: {
      identity,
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
  searchPage = searchSourcePage,
) {
  const parsed = parseSeason(item.title);
  const base = relationBase(item.title)
    .normalize("NFKC")
    .replace(/[\p{P}\p{S}]/gu, "")
    .trim();
  const next = Math.min(99, Math.max(1, ...knownNumbers, parsed.number) + 1);
  const [related, results] = await Promise.all([
    request("/seasons", {
      series_id: item.sourceId,
      title: item.title,
      any: "1",
    }).catch(() => ({ seasons: [] })),
    // The upstream treats 第二季, 第2季, and a bare 2 differently. Keep all variants.
    (async () => {
      const queries = [base, ...searchQueries(item.title, knownNumbers)].filter((q, i, all) => all.indexOf(q) === i);
      const results = [];
      for (let i = 0; i < queries.length; i += 4)
        results.push(...await Promise.allSettled(queries.slice(i, i + 4).map((q) => searchPage(q))));
      return results;
    })(),
  ]);
  if (!Array.isArray(related.seasons))
    throw new Error("红果关联季度响应格式异常");
  const pages = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  if (!pages.length && !related.seasons.length) {
    const failure = results.find((result) => result.status === "rejected");
    throw failure?.status === "rejected" ? failure.reason : new Error("季度搜索无可用响应");
  }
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
  related.seasons.map(sourceItem).forEach(include);
  pages.forEach((page) => page.items.forEach(include));
  // Also look ahead using the largest explicit season discovered in this batch.
  const largest = Math.max(
    parsed.number,
    ...[...map.values()].map((x) => parseSeason(x.title).number),
  );
  if (largest >= next && largest < 99) {
    const further = await searchPage(`${base}${largest + 1}`);
    further.items.forEach(include);
  }
  let page = results[0]?.status === "fulfilled" ? results[0].value : undefined;
  for (let n = 0; page?.hasMore && n < 2; n++) {
    const previousOffset = page.nextOffset;
    if (previousOffset <= 0) throw new Error("季度搜索分页游标异常");
    const size = map.size;
    page = await searchPage(base, previousOffset);
    if (page.hasMore && page.nextOffset <= previousOffset)
      throw new Error("季度搜索分页游标没有前进");
    page.items.forEach(include);
    if (map.size === size) break;
  }
  // Official identities decide membership before the title fallback.
  const candidates = [...map.values()];
  for (let i = 0; i < candidates.length; i += 4)
    await Promise.all(
      candidates.slice(i, i + 4).map(async (c) => {
        c.identity = await sourceIdentity(c.sourceId);
      }),
    );
  return candidates;
}
export async function searchSource(q: string, offset = 0) {
  if (offset !== 0) return { ...await searchSourcePage(q, offset), warning: "" };
  // Request-local memoization: variants shared by recovery and season discovery
  // use the same upstream page without caching incomplete searches across users.
  const pending = new Map<string, ReturnType<typeof searchSourcePage>>();
  const searchPage = (query: string, skip = 0) => {
    const key = JSON.stringify([query, skip]);
    if (!pending.has(key)) pending.set(key, searchSourcePage(query, skip));
    return pending.get(key)!;
  };
  const page = await searchPage(q);
  const items = new Map(page.items.map((x) => [x.sourceId, x]));
  const errors: string[] = [];
  // Recover even when there is no exact anchor, or the base query only found a sequel.
  const family = page.items.filter((x) => titleRelevance(q, x.title) === 2);
  const numbers = new Set(family.map((x) => parseSeason(x.title).number));
  const largest = Math.max(1, ...numbers);
  const complete = family.length > 1 && Array.from({ length: largest }, (_, i) => i + 1).every((n) => numbers.has(n));
  // A populated series card needs only one look-ahead. Reserve the broader
  // recovery plan for missing first/earlier seasons and searches with no anchor.
  const queries = complete
    ? [`${relationBase(q)}${Math.min(99, largest + 1)}`]
    : searchQueries(q);
  for (let i = 0; i < queries.length; i += 4) {
    const results = await Promise.allSettled(queries.slice(i, i + 4).map((query) => searchPage(query)));
    for (const result of results) {
      if (result.status === "fulfilled") {
        for (const item of result.value.items)
          if (titleRelevance(q, item.title)) items.set(item.sourceId, item);
      } else errors.push(String(result.reason));
    }
  }
  const anchor = [...items.values()].find((x) => titleRelevance(q, x.title));
  if (anchor && !complete) {
    try {
      for (const item of await seasonCandidates(anchor, [], searchPage))
        if (titleRelevance(q, item.title)) items.set(item.sourceId, item);
    } catch (e) { errors.push(e instanceof Error ? e.message : "请求失败"); }
  }
  return {
    ...page,
    items: [...items.values()].sort((a, b) =>
      titleRelevance(q, b.title) - titleRelevance(q, a.title) ||
      (titleRelevance(q, a.title) && titleRelevance(q, b.title)
        ? (a.identity?.index || parseSeason(a.title).number) - (b.identity?.index || parseSeason(b.title).number) : 0)),
    warning: errors.length ? `搜索结果已返回，部分补查失败：${errors[0]}` : "",
  };
}

const identityCache = new Map<
  string,
  { expires: number; value: OfficialIdentity | undefined }
>();
export async function sourceIdentity(
  id: string,
): Promise<OfficialIdentity | undefined> {
  const key = `${process.env.HONGGUO_URL}:${id}`,
    cached = identityCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  let value: OfficialIdentity | undefined;
  try {
    const d = await request("/season-identity", { series_id: id });
    const enabled = d.is_multi_season;
    if (
      d.series_id === id &&
      (enabled === undefined ||
        enabled === true ||
        enabled === 1 ||
        enabled === "1" ||
        enabled === "true") &&
      typeof d.related_album_id === "string" &&
      /^\d{8,24}$/.test(d.related_album_id) &&
      Number.isInteger(d.season_index) &&
      Number(d.season_index) > 0 &&
      Number(d.season_index) <= 99
    ) {
      value = {
        albumId: d.related_album_id,
        index: Number(d.season_index),
        contentType: string(d.content_type),
        aiType: string(d.ai_usage_type),
      };
    }
  } catch {
    /* Older/unavailable source: use the conservative algorithm instead. */
  }
  if (identityCache.size >= 256)
    identityCache.delete(identityCache.keys().next().value!);
  identityCache.set(key, {
    value,
    expires: Date.now() + (value ? 300000 : 15000),
  });
  return value;
}
