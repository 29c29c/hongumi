import Link from "next/link";
import { db } from "@/lib/db";
import { Form, Hidden } from "./form";
import { Empty } from "./ui";
import AdminSection from "./admin-section";
export default async function CatalogEntries({
  input,
}: {
  input: {
    catalog?: string;
    catalogQ?: string;
    catalogPage?: string;
    panel?: string;
  };
}) {
  const kind =
      input.catalog === "novel" || input.catalog === "series"
        ? input.catalog
        : "season",
    q = (input.catalogQ || "").trim().slice(0, 120),
    page = Math.max(
      1,
      Math.min(10000, Math.floor(Number(input.catalogPage) || 1)),
    );
  const where = q
    ? { title: { contains: q, mode: "insensitive" as const } }
    : {};
  const url = (type = kind, n = 1) =>
    `/admin?${new URLSearchParams({ panel: "catalog", catalog: type, catalogQ: q, catalogPage: String(n) })}#catalog-entries`;
  const [total, rows, blocked] = await Promise.all([
    kind === "season"
      ? db.season.count({ where })
      : kind === "novel"
        ? db.novel.count({ where })
        : db.series.count({ where: { ...where, mergedIntoId: null } }),
    kind === "season"
      ? db.season
          .findMany({
            where,
            include: {
              series: {
                include: { _count: { select: { subscriptions: true } } },
              },
              _count: { select: { collections: true } },
            },
            take: 20,
            skip: (page - 1) * 20,
            orderBy: { createdAt: "desc" },
          })
          .then((rows) =>
            rows.map((s) => ({
              id: s.id,
              title: s.title,
              summary: s.summary,
              href: `/subject/${s.id}`,
              note: `${s.episodeCount} 集 · ${s._count.collections} 人收藏 · 所属系列 ${s.series._count.subscriptions} 人订阅`,
            })),
          )
      : kind === "novel"
        ? db.novel
            .findMany({
              where,
              include: { _count: { select: { collections: true } } },
              take: 20,
              skip: (page - 1) * 20,
              orderBy: { createdAt: "desc" },
            })
            .then((rows) =>
              rows.map((n) => ({
                id: n.id,
                title: n.title,
                summary: n.summary,
                href: `/novel/${n.id}`,
                note: `${n.chapterCount} 章 · ${n._count.collections} 人收藏`,
              })),
            )
        : db.series
            .findMany({
              where: { ...where, mergedIntoId: null },
              include: {
                _count: { select: { seasons: true, subscriptions: true } },
              },
              take: 20,
              skip: (page - 1) * 20,
              orderBy: { createdAt: "desc" },
            })
            .then((rows) =>
              rows.map((s) => ({
                id: s.id,
                title: s.title,
                summary: "",
                href: `/series/${s.id}`,
                note: `${s._count.seasons} 个季度 · ${s._count.subscriptions} 人订阅`,
              })),
            ),
    db.catalogBlock.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
  ]);
  return (
    <section id="catalog-entries">
      <AdminSection title="收录条目管理" open={input.panel === "catalog"}>
        <nav className="tabs" aria-label="条目管理分类">
          {[
            ["season", "短剧季度"],
            ["series", "整个系列"],
            ["novel", "小说"],
          ].map(([key, label]) => (
            <Link
              key={key}
              className={kind === key ? "active" : ""}
              href={url(key)}
            >
              {label}
            </Link>
          ))}
        </nav>
        <form action="/admin#catalog-entries" className="search-bar">
          <Hidden name="catalog" value={kind} />
          <Hidden name="panel" value="catalog" />
          <input
            name="catalogQ"
            aria-label="搜索已收录条目"
            placeholder="按名称搜索已收录条目"
            defaultValue={q}
          />
          <button>搜索条目</button>
        </form>
        <p className="muted">
          共 {total} 个条目。删除会影响所有用户，必须输入完整名称确认。
        </p>
        {rows.length ? (
          rows.map((row) => (
            <article className="catalog-entry" key={row.id}>
              <h3>
                <Link href={row.href}>{row.title}</Link>
              </h3>
              <p className="muted">{row.note}</p>
              <div className="catalog-entry-tools">
                <details>
                  <summary>编辑条目信息</summary>
                  <Form command="admin.catalog.edit">
                    <Hidden name="kind" value={kind} />
                    <Hidden name="id" value={row.id} />
                    <label>
                      条目名称
                      <input
                        name="title"
                        required
                        maxLength={200}
                        defaultValue={row.title}
                      />
                    </label>
                    {kind !== "series" ? (
                      <label>
                        简介
                        <textarea
                          aria-label="简介"
                          name="summary"
                          maxLength={10000}
                          rows={4}
                          defaultValue={row.summary}
                        />
                      </label>
                    ) : null}
                    <button>保存条目信息</button>
                  </Form>
                </details>
                <details className="catalog-delete">
                  <summary>删除条目及用户记录</summary>
                  <p className="error">
                    {kind === "season"
                      ? "将删除本季所有用户的收藏、评分、评价、分集进度、动态和通知，并取消所属系列的全部订阅；其他季度保留。"
                      : kind === "series"
                        ? "将删除该系列全部季度及所有用户的收藏、进度、评价、动态、通知与订阅。"
                        : "将删除小说、章节及所有用户的收藏、阅读进度、评价和动态，并移除改编关系；关联短剧保留。"}
                    后台将停止自动重新收录。
                  </p>
                  <Form
                    command="admin.catalog.delete"
                    confirm="这会永久删除所有用户的相关记录，并取消相关订阅，无法撤销。确定继续？"
                  >
                    <Hidden name="kind" value={kind} />
                    <Hidden name="id" value={row.id} />
                    <label>
                      输入完整名称确认删除
                      <input
                        aria-label={`确认删除 ${row.title}`}
                        name="confirmation"
                        required
                        autoComplete="off"
                        placeholder={row.title}
                      />
                    </label>
                    <button className="danger">永久删除条目</button>
                  </Form>
                </details>
              </div>
            </article>
          ))
        ) : (
          <Empty>没有匹配的收录条目。</Empty>
        )}
        <nav className="pagination" aria-label="条目管理分页">
          {page > 1 ? (
            <Link href={url(kind, page - 1)}>← 上一页</Link>
          ) : (
            <span />
          )}
          <span className="muted">
            第 {page} / {Math.max(1, Math.ceil(total / 20))} 页
          </span>
          {page * 20 < total ? (
            <Link href={url(kind, page + 1)}>下一页 →</Link>
          ) : null}
        </nav>
        {blocked.length ? (
          <details className="catalog-blocks">
            <summary>
              已删除条目 · 恢复收录（最近 {blocked.length} 项，可按名称搜索）
            </summary>
            {blocked.map((b) => (
              <div key={b.id} className="catalog-block-row">
                <span>
                  {b.title}{" "}
                  <small className="muted">
                    {b.kind === "novel" ? "小说" : "短剧"} · {b.sourceId}
                  </small>
                </span>
                <Form
                  command="admin.catalog.restore"
                  confirm="重新收录此条目并检查关联数据？已删除的收藏、评价和订阅不会恢复。"
                >
                  <Hidden name="id" value={b.id} />
                  <button>恢复收录</button>
                </Form>
              </div>
            ))}
          </details>
        ) : null}
      </AdminSection>
    </section>
  );
}
