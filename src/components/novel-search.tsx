import CatalogueList from "./catalogue-list";
import Link from "next/link";
import { db } from "@/lib/db";
import { currentUser, rateLimit } from "@/lib/auth";
import { searchNovels } from "@/lib/fanqie";
import { Cover, Section, Empty } from "./ui";
import { Form, Hidden } from "./form";

export default async function NovelSearch({
  q,
  offset,
  sort,
  page,
}: {
  q: string;
  offset: number;
  sort?: string;
  page?: string;
}) {
  const user = await currentUser();
  let result: Awaited<ReturnType<typeof searchNovels>> | null = null,
    error = "";
  if (q)
    try {
      await rateLimit(`fanqie-search:${user?.id || "public"}`, 60, 60);
      result = await searchNovels(q, offset);
    } catch (e) {
      error = e instanceof Error ? e.message : "搜索失败";
    }
  const known = await db.novel.findMany({
    where: { sourceId: { in: result?.items.map((i) => i.sourceId) || [] } },
    select: { id: true, sourceId: true },
  });
  const ids = new Map(known.map((n) => [n.sourceId, n.id]));
  const blocks = await db.catalogBlock.findMany({
    where: {
      kind: "novel",
      sourceId: { in: result?.items.map((i) => i.sourceId) || [] },
    },
  });
  const deleted = new Map(blocks.map((b) => [b.sourceId, b.id]));
  return (
    <>
      <div className="page-heading">
        <h1>发现小说</h1>
      </div>
      <nav className="tabs">
        <Link href="/search">短剧</Link>
        <Link className="active" href="/search?type=novel">
          小说
        </Link>
      </nav>
      <form className="search-bar" action="/search">
        <Hidden name="type" value="novel" />
        <input
          name="q"
          aria-label="搜索小说"
          defaultValue={q}
          placeholder="输入书名或作者…"
          maxLength={120}
          required
        />
        <button className="primary">搜索小说</button>
      </form>
      <div className="two-columns">
        <main>
          <Section title="本站已收录小说">
            <CatalogueList
              type="novel"
              input={{ q, sort, page }}
              viewerId={user?.id}
            />
          </Section>
          {q ? (
            <Section title={q ? `“${q}”的小说搜索结果` : "本站小说"}>
              {error ? (
                <p role="alert" className="error">
                  {error}。已收录小说仍可访问。
                </p>
              ) : null}
              {result?.items.map((item) => (
                <article className="season-row" key={item.sourceId}>
                  <Cover season={item} small />
                  <div className="row-body">
                    <h3>{item.title}</h3>
                    <p className="muted">{item.author}</p>
                    <p>{item.summary.slice(0, 180)}</p>
                    {ids.has(item.sourceId) ? (
                      <Link href={`/novel/${ids.get(item.sourceId)}`}>
                        查看小说 →
                      </Link>
                    ) : deleted.has(item.sourceId) ? (
                      user?.role === "ADMIN" ? (
                        <Form
                          command="admin.catalog.restore"
                          confirm="恢复收录此小说？已删除的个人记录不会恢复。"
                        >
                          <Hidden
                            name="id"
                            value={deleted.get(item.sourceId)!}
                          />
                          <button>恢复收录小说</button>
                        </Form>
                      ) : (
                        <p className="muted">
                          管理员已删除此条目，仅管理员可恢复收录。
                        </p>
                      )
                    ) : user ? (
                      <Form command="novel.import">
                        <Hidden name="text" value={item.sourceId} />
                        <button>收录小说与改编剧</button>
                      </Form>
                    ) : (
                      <Link href="/account">登录后收录</Link>
                    )}
                  </div>
                </article>
              ))}
              {result?.items.length === 0 ? (
                <Empty>没有找到小说，试试其他关键词或通过作品链接导入。</Empty>
              ) : null}
              {result?.hasMore ? (
                <Link
                  href={`/search?type=novel&q=${encodeURIComponent(q)}&offset=${result.nextOffset}`}
                >
                  下一页 →
                </Link>
              ) : null}
            </Section>
          ) : null}
        </main>
        <aside>
          <Section title="从番茄小说导入">
            {user ? (
              <Form command="novel.import">
                <label>
                  官网作品链接或 ID
                  <textarea
                    name="text"
                    rows={3}
                    maxLength={4000}
                    required
                    placeholder="https://fanqienovel.com/page/…"
                  />
                </label>
                <button className="primary">导入小说</button>
                <p className="muted">
                  资料和全部关联短剧将在后台收录，不会自动加入个人收藏。
                </p>
              </Form>
            ) : (
              <Link href="/account">登录后导入</Link>
            )}
          </Section>
        </aside>
      </div>
    </>
  );
}
