import { publicEvaluationUser } from "@/lib/evaluation-privacy";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { novelJobState } from "@/lib/novels";
import { readingStatuses } from "@/lib/fanqie-rules";
import { Cover, Section, Time, SeasonRow } from "./ui";
import { Form, Hidden } from "./form";
import { NovelCollectionEditor } from "./novel-ui";

const tabs = {
  overview: "概览",
  chapters: "章节",
  relations: "关联",
  comments: "吐槽",
  reviews: "评论",
};
export default async function NovelSubject({
  id,
  tab = "overview",
  page = 1,
}: {
  id: string;
  tab?: string;
  page?: number;
}) {
  if (!(tab in tabs)) notFound();
  const user = await currentUser();
  const novel = await db.novel.findUnique({ where: { id } });
  if (!novel) notFound();
  const count = await db.novelChapter.count({ where: { novelId: id } });
  page = Math.max(
    1,
    Math.min(
      Number.isFinite(page) ? Math.floor(page) : 1,
      Math.max(1, Math.ceil(count / 100)),
    ),
  );
  const [
    mine,
    chapters,
    progress,
    collections,
    reviews,
    ownReview,
    ratings,
    relations,
    jobs,
  ] = await Promise.all([
    user
      ? db.novelCollection.findUnique({
          where: { userId_novelId: { userId: user.id, novelId: id } },
        })
      : null,
    db.novelChapter.findMany({
      where: { novelId: id },
      orderBy: [{ number: "asc" }, { id: "asc" }],
      skip: tab === "chapters" ? (page - 1) * 100 : 0,
      take: tab === "chapters" ? 100 : 40,
    }),
    user
      ? db.novelProgress.findMany({
          where: { userId: user.id, chapter: { novelId: id } },
        })
      : [],
    db.novelCollection.findMany({
      where: { novelId: id, private: false, user: publicEvaluationUser },
      include: { user: { select: { username: true } } },
      orderBy: { updatedAt: "desc" },
      take: 50,
    }),
    db.novelReview.findMany({
      where: {
        novelId: id,
        user: { ...publicEvaluationUser, novelCollections: { some: { novelId: id, private: false } } },
      },
      include: { user: { select: { username: true } } },
      orderBy: { updatedAt: "desc" },
      take: 50,
    }),
    user
      ? db.novelReview.findUnique({
          where: { userId_novelId: { userId: user.id, novelId: id } },
        })
      : null,
    db.novelCollection.aggregate({
      where: { novelId: id, private: false, user: publicEvaluationUser, rating: { not: null } },
      _avg: { rating: true },
      _count: { rating: true },
    }),
    db.adaptation.findMany({
      where: { novelId: id, rejected: false },
      include: { season: true },
      orderBy: { checkedAt: "desc" },
    }),
    novelJobState(id),
  ]);
  const states = new Map(progress.map((p) => [p.chapterId, p]));
  const done = progress.filter((p) => p.read).length;
  const completed = jobs
      .filter((j) => j.status === "DONE")
      .reduce((s, j) => s + j._count._all, 0),
    failed = jobs
      .filter((j) => j.status === "FAILED")
      .reduce((s, j) => s + j._count._all, 0),
    pending = jobs
      .filter((j) => j.status !== "DONE" && j.status !== "FAILED")
      .reduce((s, j) => s + j._count._all, 0);
  return (
    <>
      <div className="subject-title">
        <h1>
          <Link href={`/novel/${id}`}>{novel.title}</Link> <span>小说</span>
        </h1>
      </div>
      <nav className="tabs" aria-label="小说条目导航">
        {Object.entries(tabs).map(([k, v]) => (
          <Link
            key={k}
            className={k === tab ? "active" : ""}
            href={`/novel/${id}${k === "overview" ? "" : `/${k}`}`}
          >
            {v}
          </Link>
        ))}
      </nav>
      <div className="subject-layout novel-layout">
        <aside className="subject-info">
          <Cover season={novel} />
          <dl>
            <dt>作者</dt>
            <dd>{novel.author || "暂无"}</dd>
            <dt>字数</dt>
            <dd>
              {novel.wordCount
                ? `${(novel.wordCount / 10000).toFixed(1)} 万字`
                : "暂无"}
            </dd>
            <dt>章节</dt>
            <dd>{novel.chapterCount || "暂无"}</dd>
            <dt>状态</dt>
            <dd>{novel.sourceStatus || "获取中"}</dd>
            <dt>最新章节</dt>
            <dd>{novel.latestChapter || "暂无"}</dd>
            <dt>最近同步</dt>
            <dd>
              <Time date={novel.syncedAt} />
            </dd>
          </dl>
          <a
            href={`https://fanqienovel.com/page/${novel.sourceId}`}
            target="_blank"
            rel="noreferrer"
          >
            番茄官方作品页 ↗
          </a>
          {user ? (
            <Form command="novel.sync">
              <Hidden name="novelId" value={id} />
              <button className="text-button">重新同步资料与改编剧</button>
            </Form>
          ) : null}
        </aside>
        <main className="subject-main">
          {novel.syncError ? (
            <p role="alert" className="error">
              同步未完成：{novel.syncError}。已有记录已保留。
            </p>
          ) : null}
          {pending || failed || !novel.syncedAt ? (
            <div className="catalog-state" role="status">
              后台收录：{completed} 项完成 · {pending} 项待处理／执行中 ·{" "}
              {failed} 项失败。
              <Link href={`/novel/${id}/${tab === "overview" ? "" : tab}`}>
                刷新状态
              </Link>
              {failed && user?.role === "ADMIN" ? (
                <Link href="/admin">处理失败任务 →</Link>
              ) : null}
            </div>
          ) : null}
          {tab === "overview" ? (
            <>
              <Section
                title="阅读进度"
                aside={<Link href={`/novel/${id}/chapters`}>全部章节 →</Link>}
              >
                <p className="progress-caption">
                  {user
                    ? `已读 ${done} / ${novel.chapterCount} 章；进度与整本评分、状态独立。`
                    : "登录后记录阅读进度。"}
                </p>
                <div className="progress-grid">
                  {chapters.map((c) => (
                    <Link
                      key={c.id}
                      className={`ep-square ${states.get(c.id)?.read ? "watched" : ""}`}
                      href={`/chapter/${c.id}`}
                      title={c.title}
                    >
                      {c.number}
                    </Link>
                  ))}
                </div>
              </Section>
              <Section title="简介">
                <div className="prose">
                  {novel.summary || "小说资料将在后台获取。"}
                </div>
              </Section>
            </>
          ) : null}
          {tab === "chapters" ? (
            <Section title={`目录 · ${count} 章`}>
              <p className="muted">分卷为原作内部目录，不单独收藏或评分。</p>
              {chapters.map((c, i) => (
                <div key={c.id}>
                  {(i === 0 || chapters[i - 1].volume !== c.volume) &&
                  c.volume ? (
                    <h3 className="volume-heading">{c.volume}</h3>
                  ) : null}
                  <article className="episode-row">
                    <span
                      className={`episode-number ${states.get(c.id)?.read ? "watched" : ""}`}
                    >
                      {c.number}
                    </span>
                    <div>
                      <h3>
                        <Link href={`/chapter/${c.id}`}>{c.title}</Link>
                      </h3>
                      {states.get(c.id)?.comment ? (
                        <p className="muted">
                          我的吐槽：{states.get(c.id)?.comment}
                        </p>
                      ) : null}
                    </div>
                    {user ? (
                      <Form command="novel.progress">
                        <Hidden name="chapterId" value={c.id} />
                        <Hidden name="read" value={!states.get(c.id)?.read} />
                        <button>
                          {states.get(c.id)?.read ? "撤销已读" : "读过"}
                        </button>
                      </Form>
                    ) : null}
                  </article>
                </div>
              ))}
              <div className="pagination">
                {page > 1 ? (
                  <Link href={`/novel/${id}/chapters?page=${page - 1}`}>
                    ← 上一页
                  </Link>
                ) : null}
                <span>
                  第 {page} / {Math.max(1, Math.ceil(count / 100))} 页
                </span>
                {page * 100 < count ? (
                  <Link href={`/novel/${id}/chapters?page=${page + 1}`}>
                    下一页 →
                  </Link>
                ) : null}
              </div>
            </Section>
          ) : null}
          {tab === "overview" || tab === "relations" ? (
            <Section title={`改编剧 · ${relations.length}`}>
              <p className="muted">
                同一原作可能有多个独立改编版本，季度关系以各剧系列为准。
              </p>
              {relations.length ? (
                relations.map((r) => (
                  <div key={r.id}>
                    {r.season ? (
                      <SeasonRow season={r.season} />
                    ) : (
                      <p>
                        作品 {r.sourceId} · 后台收录中（失败项可在管理页重试）
                      </p>
                    )}
                    {user?.role === "ADMIN" ? (
                      <Form
                        command="admin.novel.unlink"
                        confirm="移除后自动同步不会恢复此关联，确定吗？"
                      >
                        <Hidden name="id" value={r.id} />
                        <button className="text-button">移除错误关联</button>
                      </Form>
                    ) : null}
                  </div>
                ))
              ) : (
                <p className="muted">
                  暂无已发现的官方改编关系；这不代表没有改编剧。
                </p>
              )}
            </Section>
          ) : null}
          {tab === "comments" || tab === "overview" ? (
            <Section title="整本吐槽">
              {collections
                .filter((c) => c.comment)
                .map((c) => (
                  <article className="comment-row" key={c.id}>
                    <div>
                      <Link
                        href={`/user/${encodeURIComponent(c.user.username)}?type=novel`}
                      >
                        {c.user.username}
                      </Link>
                      <span className="muted">
                        {" "}
                        · {readingStatuses[c.status]}{" "}
                        {c.rating ? `· ${c.rating} 分` : ""}
                      </span>
                      <p className="prose">{c.comment}</p>
                    </div>
                  </article>
                ))}
            </Section>
          ) : null}
          {tab === "reviews" ? (
            <>
              <Section title="小说长评">
                {reviews.map((r) => (
                  <article className="comment-row" key={r.id}>
                    <div>
                      <h3>
                        <Link href={`/novel-review/${r.id}`}>{r.title}</Link>
                      </h3>
                      <p className="muted">{r.user.username}</p>
                      <p>{r.body.slice(0, 160)}</p>
                    </div>
                  </article>
                ))}
              </Section>
              {user ? (
                <Section title={ownReview ? "编辑我的长评" : "写一篇长评"}>
                  <Form command="novel.review">
                    <Hidden name="novelId" value={id} />
                    <label>
                      标题
                      <input
                        name="title"
                        maxLength={120}
                        defaultValue={ownReview?.title}
                        required
                      />
                    </label>
                    <label>
                      正文
                      <textarea
                        name="body"
                        rows={10}
                        maxLength={30000}
                        defaultValue={ownReview?.body}
                        required
                      />
                    </label>
                    <p className="muted">长评跟随整本收藏及账户的评价隐私设置。</p>
                    <button className="primary">保存小说长评</button>
                  </Form>
                </Section>
              ) : null}
            </>
          ) : null}
        </main>
        <aside className="subject-collection">
          <Section title="我的阅读收藏">
            {user ? (
              <>
                <NovelCollectionEditor novelId={id} collection={mine} />
                {mine ? (
                  <>
                    <p>
                      {readingStatuses[mine.status]}
                      {mine.private ? " · 私密" : ""}
                      {mine.rating ? ` · ${mine.rating} 分` : ""}
                    </p>
                    <p className="prose">{mine.comment}</p>
                  </>
                ) : null}
              </>
            ) : (
              <Link href="/account">登录后记录阅读</Link>
            )}
          </Section>
          <Section title="评分">
            <p className="rating-value">
              {ratings._avg.rating?.toFixed(1) || "—"}
            </p>
            <p className="muted">{ratings._count.rating} 人公开评分</p>
          </Section>
        </aside>
      </div>
    </>
  );
}
