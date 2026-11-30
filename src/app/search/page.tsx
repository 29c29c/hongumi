import CatalogueList from "@/components/catalogue-list";
import NovelSearch from "@/components/novel-search";
import Link from "next/link";
import { db } from "@/lib/db";
import { currentUser, rateLimit } from "@/lib/auth";
import { searchSource } from "@/lib/upstream";
import { Form, Hidden } from "@/components/form";
import { Cover, Empty, Section } from "@/components/ui";
export default async function Search({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    offset?: string;
    source?: string;
    type?: string;
    sort?: string;
    page?: string;
  }>;
}) {
  const { q: raw, offset: rawOffset, source, type, sort, page } = await searchParams;
  const q = (raw || "").trim().slice(0, 120),
    offset = Math.max(0, Math.min(10000, Number(rawOffset) || 0));
  if (type === "novel")
    return <NovelSearch q={q} offset={offset} sort={sort} page={page} />;
  const user = await currentUser();
  let result: Awaited<ReturnType<typeof searchSource>> | null = null,
    error = "";
  if (q) {
    try {
      await rateLimit(`search:${user?.id || "public"}`, user ? 60 : 120, 60);
      result = await searchSource(q, offset, source);
    } catch (e) {
      error = e instanceof Error ? e.message : "搜索失败";
    }
  }
  const known = await db.season.findMany({
    where: { sourceId: { in: result?.items.map((i) => i.sourceId) || [] } },
    select: { id: true, sourceId: true },
  });
  const ids = new Map(known.map((i) => [i.sourceId, i.id]));
  const blocks = await db.catalogBlock.findMany({
    where: {
      kind: "season",
      sourceId: { in: result?.items.map((i) => i.sourceId) || [] },
    },
  });
  const deleted = new Map(blocks.map((b) => [b.sourceId, b.id]));
  return (
    <>
      <div className="page-heading">
        <h1>发现短剧</h1>
      </div>
      <nav className="tabs">
        <Link className="active" href="/search">
          短剧
        </Link>
        <Link href="/search?type=novel">小说</Link>
      </nav>
      <form className="search-bar" action="/search">
        <input
          aria-label="搜索短剧"
          name="q"
          defaultValue={q}
          placeholder="输入剧名，搜索红果短剧…"
          maxLength={120}
          required
        />
        <button className="primary">搜索</button>
      </form>
      <div className="two-columns">
        <main>
          <Section title="本站已收录短剧">
            <CatalogueList
              type="season"
              input={{ q, sort, page }}
              viewerId={user?.id}
            />
          </Section>
          {q ? (
            <Section title={q ? `“${q}”的搜索结果` : "搜索你想看的故事"}>
              {error ? (
                <p className="error" role="alert">
                  {error}。已收录条目仍可访问，请稍后重试。
                </p>
              ) : null}
              {result?.warning ? (
                <p role="status" className="error">
                  {result.warning}
                </p>
              ) : null}
              {result?.items.map((item) => (
                <article className="season-row" key={item.sourceId}>
                  <Cover season={item} small />
                  <div className="row-body">
                    <h3>
                      {ids.has(item.sourceId) ? (
                        <Link href={`/subject/${ids.get(item.sourceId)}`}>
                          {item.title}
                        </Link>
                      ) : (
                        item.title
                      )}
                    </h3>
                    <p className="muted">
                      {item.episodeCount} 集 / {item.producer || "制作方暂无"}
                    </p>
                    <p>{item.summary || "简介暂无"}</p>
                    {ids.has(item.sourceId) ? (
                      <Link href={`/subject/${ids.get(item.sourceId)}`}>
                        查看条目 →
                      </Link>
                    ) : deleted.has(item.sourceId) ? (
                      user?.role === "ADMIN" ? (
                        <Form
                          command="admin.catalog.restore"
                          confirm="恢复收录并检查关联季度？已删除的个人记录不会恢复。"
                        >
                          <Hidden
                            name="id"
                            value={deleted.get(item.sourceId)!}
                          />
                          <button>恢复收录并查看</button>
                        </Form>
                      ) : (
                        <p className="muted">
                          管理员已删除此条目，仅管理员可恢复收录。
                        </p>
                      )
                    ) : user ? (
                      <Form command="import">
                        <Hidden name="sourceId" value={item.sourceId} />
                        <Hidden name="query" value={q} />
                        <button>收录并查看</button>
                      </Form>
                    ) : (
                      <Link href="/account">登录后收录 →</Link>
                    )}
                  </div>
                </article>
              ))}
              {result?.items.length === 0 ? (
                <Empty>没有找到匹配的短剧，试试别的关键词。</Empty>
              ) : null}
              <div className="pagination">
                {offset > 0 ? (
                  <Link href={`/search?q=${encodeURIComponent(q)}`}>
                    回到第一页
                  </Link>
                ) : null}
                {result?.hasMore ? (
                  <Link
                    href={`/search?q=${encodeURIComponent(q)}&offset=${result.nextOffset}&source=${result.provider}`}
                  >
                    下一页 →
                  </Link>
                ) : null}
              </div>
            </Section>
          ) : null}
        </main>
        <aside>
          <Section title="从红果分享导入">
            {user ? (
              <Form command="share">
                <label>
                  链接或分享文案
                  <textarea
                    name="text"
                    rows={5}
                    maxLength={4000}
                    required
                    placeholder="粘贴红果 App 复制的整段分享文案…"
                  />
                </label>
                <button>解析并收录</button>
              </Form>
            ) : (
              <p>
                <Link href="/account">登录</Link>后可导入。
              </p>
            )}
          </Section>
          <p className="muted">
            条目按需收录。数据暂不可用时，你的已有进度和评价会继续保存。
          </p>
        </aside>
      </div>
    </>
  );
}
