import Link from "next/link";
import {
  catalogueOptions,
  getCatalogue,
  type CatalogueType,
  type CatalogueSort,
} from "@/lib/catalogue-list";
import { Cover, Empty } from "./ui";
import QuickCollection from "./quick-collection";
import { selectedTag } from "@/lib/tags";
export default async function CatalogueList({
  type,
  input,
  viewerId,
  ranking = false,
}: {
  type: CatalogueType;
  input: { sort?: string; page?: string; q?: string; tag?: string };
  viewerId?: string;
  ranking?: boolean;
}) {
  const options = catalogueOptions({
    ...input,
    sort: ranking
      ? ["rating", "hot", "latest"].includes(input.sort || "")
        ? input.sort
        : "rating"
      : input.sort === "hot"
        ? "hot"
        : "latest",
  });
  const tag = ranking ? selectedTag(input.tag) : "";
  const result = await getCatalogue(
    type,
    { ...options, q: input.q, tag },
    viewerId,
  );
  const root = ranking ? "/rank" : "/search";
  const url = (sort: CatalogueSort = options.sort, page = 1) =>
    `${root}?${new URLSearchParams({ ...(type === "novel" ? { type: "novel" } : {}), sort, ...(tag ? { tag } : {}), ...(input.q ? { q: input.q } : {}), ...(page > 1 ? { page: String(page) } : {}) })}`;
  return (
    <div className="catalogue-list">
      <div className="catalogue-toolbar">
        <span className="muted">
          {result.total} 部{type === "novel" ? "小说" : "短剧"}
        </span>
        <nav aria-label={ranking ? "排行榜排序" : "本站条目排序"}>
          {(ranking
            ? [
                ["rating", "评分"],
                ["hot", "最热"],
                ["latest", "最新"],
              ]
            : [
                ["latest", "最新"],
                ["hot", "最热"],
              ]
          ).map(([key, label]) => (
            <Link
              className={options.sort === key ? "selected" : ""}
              aria-current={options.sort === key ? "page" : undefined}
              key={key}
              href={url(key as CatalogueSort)}
            >
              {label}
            </Link>
          ))}
        </nav>
      </div>
      {result.rows.length ? (
        result.rows.map((row) => (
          <article
            className="catalogue-row"
            key={row.id}
            data-entry-id={row.id}
          >
            <Link
              className="catalogue-cover"
              href={
                type === "novel" ? `/novel/${row.id}` : `/subject/${row.id}`
              }
            >
              <Cover season={row} small />
            </Link>
            <div className="catalogue-row-main">
              <div className="catalogue-row-title">
                <h3>
                  <Link
                    href={
                      type === "novel"
                        ? `/novel/${row.id}`
                        : `/subject/${row.id}`
                    }
                  >
                    {row.title}
                  </Link>
                </h3>
                {ranking ? (
                  <span className="rank-badge">Rank {row.rank}</span>
                ) : null}
              </div>
              <p className="muted catalogue-meta">{row.meta}</p>
              {ranking && row.tags.length ? (
                <div
                  className="catalogue-tags"
                  aria-label={`${row.title}的标签`}
                >
                  {row.tags.slice(0, 6).map((label) => (
                    <Link
                      key={label}
                      href={`/rank?${new URLSearchParams({ ...(type === "novel" ? { type: "novel" } : {}), sort: options.sort, tag: label })}`}
                    >
                      {label}
                    </Link>
                  ))}
                </div>
              ) : null}
              <p className="catalogue-summary">
                {row.summary ? row.summary.slice(0, 130) : "简介暂无"}
                {row.summary.length > 130 ? "…" : ""}
              </p>
              <div className="catalogue-rating">
                <span className="rating-stars" aria-hidden="true">
                  <span>★★★★★★★★★★</span>
                  <span style={{ width: `${(row.score || 0) * 10}%` }}>
                    ★★★★★★★★★★
                  </span>
                </span>
                <strong>
                  {row.score === null ? "暂无评分" : row.score.toFixed(1)}
                </strong>
                <span className="muted">
                  （{row.votes} 人评分） · {row.heat} 人收藏
                </span>
              </div>
            </div>
            <div className="catalogue-row-action">
              {viewerId ? (
                <QuickCollection
                  type={type}
                  id={row.id}
                  title={row.title}
                  status={row.status}
                  isPrivate={row.private}
                />
              ) : (
                <Link className="button" href="/account">
                  登录后收藏
                </Link>
              )}
            </div>
          </article>
        ))
      ) : (
        <Empty>
          {tag ? (
            <>
              没有标签为「{tag}」的已收录条目。
              <Link
                href={`/rank?${new URLSearchParams({ ...(type === "novel" ? { type: "novel" } : {}), sort: options.sort })}`}
              >
                查看全部
              </Link>
            </>
          ) : input.q ? (
            "本站暂无匹配条目，可在下方搜索结果中收录。"
          ) : (
            "本站还没有收录条目，搜索或通过分享链接添加第一部作品吧。"
          )}
        </Empty>
      )}
      <nav
        className="pagination"
        aria-label={ranking ? "排行榜分页" : "本站条目分页"}
      >
        {result.page > 1 ? (
          <Link href={url(options.sort, result.page - 1)}>← 上一页</Link>
        ) : (
          <span />
        )}
        <span className="muted">
          第 {result.page} / {result.pages} 页
        </span>
        {result.page < result.pages ? (
          <Link href={url(options.sort, result.page + 1)}>下一页 →</Link>
        ) : (
          <span />
        )}
      </nav>
    </div>
  );
}
