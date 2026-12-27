import { parseMetadataCheck, type MetadataCheck } from "./hongguo-metadata-check";
import { quarterRequestCheckpoint, QuarterPausedError } from "./quarter-control";
import { z } from "zod";
import { searchQueries, titleRelevance } from "./search-plan";
import { searchOfficialPage } from "./hongguo-web";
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
export class SourceReadError extends Error {
  constructor(
    public code: "HTTP" | "NETWORK" | "EMPTY" | "FORMAT" | "INCOMPLETE" | "MISMATCH" | "UNAVAILABLE" | "RATE",
    message: string,
    public status?: number,
    public check?: MetadataCheck,
  ) {
    super(message);
  }
}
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
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  await quarterRequestCheckpoint(path);
  const base = process.env.HONGGUO_URL || "http://127.0.0.1:8000";
  try {
    if (!cachedKey && !process.env.HONGGUO_API_KEY) {
      const keyResponse = await fetch(new URL("/api-key", base), {
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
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
    await quarterRequestCheckpoint(path);
    const res = await fetch(url, {
      headers: { "x-api-key": process.env.HONGGUO_API_KEY || cachedKey },
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000),
    });
    if (res.status === 401 || res.status === 403) cachedKey = "";
    if (!res.ok) {
      let check: MetadataCheck | undefined;
      let code: SourceReadError["code"] = res.status === 429 ? "RATE" : "HTTP";
      try {
        const body=await res.json(),safe=body?.safe_response;
        if (res.status === 429 || safe?.known_risk_code === true || safe?.risk_keyword === true || safe?.device_id_rejected === true)
          code = "RATE";
        else if (res.status === 502 &&
          ["EMPTY", "FORMAT", "INCOMPLETE", "MISMATCH", "UNAVAILABLE"].includes(safe?.metadata_error)) {
          code = safe.metadata_error;
          if (["INCOMPLETE", "MISMATCH", "FORMAT"].includes(code))
            check = parseMetadataCheck(safe.metadata_check);
        }
      } catch {}
      throw new SourceReadError(code, `红果数据服务暂不可用：HTTP ${res.status}`, res.status, check);
    }
    const data = await res.json();
    if (!data || typeof data !== "object" || data.error || data.ok === false)
      throw new SourceReadError("FORMAT","红果数据服务返回格式异常");
    return data;
  } catch (e) {
    if(e instanceof SourceReadError || e instanceof QuarterPausedError)throw e;
    throw new SourceReadError("NETWORK", "红果数据服务连接失败或超时");
  }
}
export async function searchSourcePage(q: string, offset = 0, signal?: AbortSignal, limit = 20) {
  return readAppPage(q, offset, signal, limit, false);
}
async function readAppPage(q: string, offset: number, signal: AbortSignal | undefined, limit: number, drama: boolean) {
  const data = await request("/search", {
    q,
    offset: String(offset),
    limit: String(limit),
    ...(drama ? { tab: "drama" } : {}),
  }, signal);
  // Older data services ignore tab and return the original general-search cursor.
  if (!Array.isArray(data.results) || (drama && offset && data.tab !== "drama"))
    throw new Error("红果搜索响应格式异常");
  return {
    provider: data.tab === "drama" ? "drama" : "app",
    items: data.results.map(sourceItem),
    hasMore: data.has_more === true,
    nextOffset: integer(data.next_offset),
  };
}
async function interactiveAppPage(q: string, signal: AbortSignal) {
  try {
    const page = await readAppPage(q, 0, signal, 10, true);
    if (page.provider === "app" || page.items.length) return page;
  } catch (error) {
    if (signal.aborted || !(error instanceof SourceReadError) ||
        error.code === "RATE" || error.status !== 502) throw error;
  }
  // Only a missing/empty drama tab or a temporary gateway failure warrants
  // general search. Do not retry an access denial, rate limit or continuation.
  return searchSourcePage(q, 0, signal, 10);
}
export async function detailSource(id: string, options: { skipIdentity?: boolean } = {}): Promise<SourceDetail> {
  sourceId.parse(id);
  const data = await request("/episodes", { series_id: id });
  const meta = z.record(z.string(), z.unknown()).parse(data.meta);
  if (!Array.isArray(data.episodes)) throw new SourceReadError("FORMAT", "红果分集响应格式异常");
  const item = sourceItem(meta);
  if (item.sourceId !== id) throw new SourceReadError("MISMATCH", "红果条目 ID 不一致", undefined, { reason: "DETAIL_ID" });
  if (/已下架|已删除|已失效|资源不存在|作品不存在/.test(string(meta.status))
    || /^(?:(?:该|本)?(?:作品|短剧|剧集|视频|资源))?(?:已下架|已删除|已失效|不存在)[！!。.]?$/.test(item.title.trim()))
    throw new SourceReadError("UNAVAILABLE", "上游条目已不可用，已保留本地资料");
  const episodes = data.episodes.map((ep: Record<string, unknown>) => ({
    sourceId: sourceId.parse(ep.vid),
    number: z.number().int().positive().parse(integer(ep.index)),
    title: string(ep.title),
    duration: integer(ep.duration),
  }));
  const listed = episodes.length;
  const unique = new Set(episodes.map((e) => e.sourceId)).size;
  let reason: MetadataCheck["reason"] | undefined;
  if (!listed || (item.episodeCount && listed !== item.episodeCount)) reason = "DETAIL_COUNT";
  else if (unique !== listed) reason = "DUPLICATE_ID";
  else if (new Set(episodes.map((e) => e.number)).size !== listed) reason = "DUPLICATE_INDEX";
  else if (episodes.some((e, i) => e.number !== i + 1)) reason = "INVALID_INDEX";
  if (reason)
    throw new SourceReadError(
      "INCOMPLETE", `分集不完整或编号重复：返回 ${listed} 集 / 标称 ${item.episodeCount} 集`,
      undefined, parseMetadataCheck({ reason, detail: item.episodeCount, listed,
        ...(unique !== listed ? { unique } : {}) }),
    );
  const identity = options.skipIdentity ? undefined : await sourceIdentity(id);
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
    }).catch(e => { if (e instanceof QuarterPausedError) throw e; return { seasons: [] }; }),
    // The upstream treats 第二季, 第2季, and a bare 2 differently. Keep all variants.
    (async () => {
      const queries = [base, ...searchQueries(item.title, knownNumbers)].filter((q, i, all) => all.indexOf(q) === i);
      const results = [];
      for (let i = 0; i < queries.length; i += 4)
        results.push(...await Promise.allSettled(queries.slice(i, i + 4).map((q) => searchPage(q))));
      return results;
    })(),
  ]);
  await quarterRequestCheckpoint();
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
export async function searchSource(q: string, offset = 0, requestedProvider?: string) {
  // Search never enumerates season identities or waits for catalog discovery.
  // A single total budget includes all optional recovery requests.
  const signal = AbortSignal.timeout(6500);
  if (offset !== 0) {
    if (requestedProvider === "web")
      return { ...await searchOfficialPage(q, offset, signal), provider: "web", warning: "" };
    try {
      const page = await readAppPage(q, offset, signal, 20, requestedProvider === "drama");
      return { ...page, warning: "" };
    } catch (error) {
      if (error instanceof SourceReadError && error.status === 410)
        throw new Error("搜索分页已过期，请回到第一页重新搜索");
      throw error;
    }
  }
  const errors: unknown[] = [];
  let page: { items: SourceSeason[]; hasMore: boolean; nextOffset: number } | undefined;
  let provider = "web";
  try { page = await searchOfficialPage(q, 0, signal); } catch (e) { errors.push(e); }
  const items = new Map(page?.items.map((x) => [x.sourceId, x]) || []);
  const hasMatch = () => [...items.values()].some((item) => titleRelevance(q, item.title));
  const base = relationBase(q);
  // At most two web variants run alongside the interactive App search.
  const variants = !hasMatch()
    ? [...new Set([base, ...base.split(/[:：]|之/).filter((part) => normalize(part).length >= 4), `${base}第`])].filter((x) => x !== q).slice(0, 2)
    : base !== q ? [base] : [];
  const jobs = variants.map(async (query) => {
    const result = await searchOfficialPage(query, 0, signal);
    return { result, provider: "web", variant: true };
  });
  if (!hasMatch()) jobs.push(interactiveAppPage(q, signal).then(result =>
    ({ result, provider: result.provider, variant: false })));
  const recovered = await Promise.allSettled(jobs);
  // Only the original query owns its continuation. A recovered keyword may
  // supply matches, but its cursor must never paginate the original query.
  if (!page?.items.length) {
    const original = recovered.find((r) => r.status === "fulfilled" && !r.value.variant);
    if (original?.status === "fulfilled") {
      page = original.value.result;
      provider = original.value.provider;
    }
  }
  for (const result of recovered) {
    if (result.status === "rejected") { errors.push(result.reason); continue; }
    if (!page) {
      page = { ...result.value.result, hasMore: false, nextOffset: 0 };
      provider = result.value.provider;
    }
    for (const item of result.value.result.items)
      if (!result.value.variant || titleRelevance(q, item.title)) items.set(item.sourceId, item);
  }
  if (!page || (!items.size && errors.length)) {
    const appError = errors.find(e => e instanceof SourceReadError);
    if (appError?.code === "RATE") throw new Error("红果搜索暂时限流");
    if (signal.aborted) throw new Error("红果搜索超时");
    throw appError || new Error("红果搜索暂不可用");
  }
  return {
    ...page,
    provider,
    items: [...items.values()].sort((a, b) =>
      titleRelevance(q, b.title) - titleRelevance(q, a.title) ||
      (titleRelevance(q, a.title) && titleRelevance(q, b.title)
        ? (a.identity?.index || parseSeason(a.title).number) - (b.identity?.index || parseSeason(b.title).number) : 0)),
    warning: !items.size ? "" : !hasMatch() ? "暂未找到匹配剧名，以下是上游返回的推荐结果。" : errors.length ? "部分来源暂不可用，已显示可用结果。" : "",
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
  } catch (e) {
    if (e instanceof QuarterPausedError) throw e;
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
