import Link from "next/link";
import { getCatalogueTags, type CatalogueType } from "@/lib/catalogue-list";
import { selectedTag } from "@/lib/tags";
export default async function RankingTags({
  type,
  tag: raw,
  sort,
}: {
  type: CatalogueType;
  tag?: string;
  sort?: string;
}) {
  const tags = await getCatalogueTags(type),
    tag = selectedTag(raw);
  const order = ["rating", "hot", "latest"].includes(sort || "")
    ? sort!
    : "rating";
  const url = (label = "") =>
    `/rank?${new URLSearchParams({ ...(type === "novel" ? { type: "novel" } : {}), sort: order, ...(label ? { tag: label } : {}) })}`;
  const chip = (item: { tag: string; count: number }) => (
    <Link
      key={item.tag}
      href={url(item.tag)}
      className={tag === item.tag ? "active" : ""}
      aria-current={tag === item.tag ? "page" : undefined}
    >
      {item.tag}
      <small>{item.count}</small>
    </Link>
  );
  return (
    <section className="ranking-tag-filter" aria-label="排行榜标签筛选">
      <div className="ranking-tag-heading">
        <h2>标签筛选</h2>
        {tag ? (
          <span>
            当前：{tag} <Link href={url()}>清除筛选</Link>
          </span>
        ) : (
          <span>按已收录条目的来源标签筛选</span>
        )}
      </div>
      <nav className="ranking-tag-options" aria-label="排行榜标签">
        <Link
          className={!tag ? "active" : ""}
          aria-current={!tag ? "page" : undefined}
          href={url()}
        >
          全部
        </Link>
        {tags.slice(0, 12).map(chip)}
        {tag && !tags.slice(0, 12).some((t) => t.tag === tag)
          ? chip({ tag, count: tags.find((t) => t.tag === tag)?.count || 0 })
          : null}
      </nav>
      {tags.length > 12 ? (
        <details className="ranking-more-tags">
          <summary>更多标签（{tags.length - 12}）</summary>
          <nav className="ranking-tag-options" aria-label="更多排行榜标签">
            {tags.slice(12).map(chip)}
          </nav>
        </details>
      ) : null}
      {!tags.length ? (
        <p className="muted">
          暂无来源标签，条目同步后会自动补充；仍可查看全部条目。
        </p>
      ) : null}
    </section>
  );
}
