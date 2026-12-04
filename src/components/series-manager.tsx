import { coverKey } from "@/lib/cover-archive";
import Link from "next/link";
import { db } from "@/lib/db";
import { searchSourcePage } from "@/lib/upstream";
import { parseSeason } from "@/lib/rules";
import { Hidden } from "./form";
import SeriesLinker, { type LinkRow } from "./series-linker";
export type SeriesManagerInput = {
  targetSeries?: string;
  seriesQ?: string;
  seriesOffset?: string;
  seriesMode?: string;
};
export default async function SeriesManager({
  series,
  input,
}: {
  series: { id: string; title: string }[];
  input: SeriesManagerInput;
}) {
  const target = series.find((s) => s.id === input.targetSeries),
    q = (input.seriesQ || "").trim().slice(0, 120),
    offset = Math.max(
      0,
      Math.min(10000, Math.floor(Number(input.seriesOffset) || 0)),
    );
  const mode = input.seriesMode === "upstream" ? "upstream" : "local";
  let error = "",
    result: Awaited<ReturnType<typeof searchSourcePage>> | undefined;
  const local = target
    ? await db.season.findMany({
        where: q
          ? { title: { contains: q, mode: "insensitive" } }
          : { seriesId: target.id },
        include: { series: { select: { title: true } } },
        take: 101,
        skip: mode === "local" ? offset : 0,
        orderBy: [{ number: "asc" }, { id: "asc" }],
      })
    : [];
  if (target && q && mode === "upstream")
    try {
      result = await searchSourcePage(q, offset);
    } catch (e) {
      error = e instanceof Error ? e.message : "红果搜索失败";
    }
  const sourceIds = result?.items.map((i) => i.sourceId) || [];
  const [known, blocked] = await Promise.all([
    db.season.findMany({
      where: { sourceId: { in: sourceIds } },
      include: { series: { select: { title: true } } },
    }),
    db.catalogBlock.findMany({
      where: { kind: "season", sourceId: { in: sourceIds } },
    }),
  ]);
  const covers = [...local, ...known].map(s => s.cover).filter(Boolean);
  const assets = await db.coverAsset.findMany({ where: { id: { in: covers.map(coverKey) }, bytes: { not: null } }, select: { id: true } });
  const localImages = new Set(assets.map(a => a.id));
  const localImage = (cover: string) => cover && localImages.has(coverKey(cover)) ? `/api/covers/${coverKey(cover)}?local=1` : "";
  const rows = new Map<string, LinkRow>(
    local.slice(0, 100).map((s) => [
      s.sourceId,
      {
        sourceId: s.sourceId,
        title: s.title,
        number: s.number,
        seriesTitle: s.series.title,
        current: s.seriesId === target?.id,
        blocked: false,
        local: true,
        producer: s.producer,
        image: localImage(s.cover),
      },
    ]),
  );
  for (const item of result?.items || []) {
    if (rows.has(item.sourceId)) continue;
    const saved = known.find((s) => s.sourceId === item.sourceId);
    rows.set(item.sourceId, {
      sourceId: item.sourceId,
      title: item.title,
      number:
        saved?.number ?? item.identity?.index ?? parseSeason(item.title).number,
      seriesTitle: saved?.series.title || "",
      current: saved?.seriesId === target?.id,
      blocked: blocked.some((b) => b.sourceId === item.sourceId),
      local: !!saved,
      producer: saved?.producer || item.producer,
      image: saved ? localImage(saved.cover) : "",
    });
  }
  return (
    <section id="series-manager">
      <p className="muted">
        先选择系列，再搜索并勾选属于它的作品。可一次调整多个季号；私有进度、评分和评价保留，不补发通知。
      </p>
      <form action="/admin#series-manager" className="series-search">
        <Hidden name="panel" value="series" />
        <label>
          选定系列
          <select
            name="targetSeries"
            aria-label="批量关联目标系列"
            defaultValue={target?.id || ""}
            required
          >
            <option value="" disabled>
              请选择系列
            </option>
            {series.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          搜索作品
          <input
            name="seriesQ"
            aria-label="搜索系列作品"
            defaultValue={q}
            maxLength={120}
            placeholder="输入剧名，选择数据库搜索或数据库+红果搜索"
          />
        </label>
        <button name="seriesMode" value="local">数据库搜索</button>
        <button name="seriesMode" value="upstream">数据库+红果搜索</button>
      </form>
      <p className="muted">当前模式：{mode === "local" ? "数据库搜索（不访问上游）" : "数据库+红果搜索"}</p>
      {error ? (
        <p className="error" role="alert">
          {error}。以下仍展示匹配的已收录条目。
        </p>
      ) : null}
      {target ? (
        <>
          <h3>关联到：{target.title}</h3>
          <SeriesLinker
            key={`${target.id}:${q}:${offset}:${mode}`}
            seriesId={target.id}
            rows={[...rows.values()]}
          />
        </>
      ) : (
        <p className="muted">选择系列后，不填关键词可查看它已有的作品。</p>
      )}
      {target && mode === "local" && local.length > 100 ? <Link href={`/admin?${new URLSearchParams({ panel: "series", targetSeries: target.id, seriesQ: q, seriesOffset: String(offset + 100), seriesMode: mode })}#series-manager`}>更多数据库搜索结果 →</Link> : null}
      {target && result?.hasMore ? (
        <p>
          <Link
            href={`/admin?${new URLSearchParams({ panel: "series", targetSeries: target.id, seriesQ: q, seriesOffset: String(result.nextOffset), seriesMode: mode })}#series-manager`}
          >
            更多红果搜索结果 →
          </Link>
          <span className="muted"> 翻页前请先提交本页勾选。</span>
        </p>
      ) : null}
    </section>
  );
}
