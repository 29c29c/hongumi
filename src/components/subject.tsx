import SyncRefresh from "./sync-refresh";
import { publicEvaluationUser } from "@/lib/evaluation-privacy";
import OriginalRelations from "./original-relations";
import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { publicReviews } from "@/lib/queries";
import { statuses } from "@/lib/rules";
import {
  CollectionEditor,
  Cover,
  Empty,
  ProgressGrid,
  Section,
  Time,
} from "./ui";
import { Form, Hidden } from "./form";
const tabs = {
  overview: "概览",
  episodes: "章节",
  relations: "关联",
  comments: "吐槽",
  reviews: "评论",
};
export default async function Subject({
  id,
  tab = "overview",
}: {
  id: string;
  tab?: string;
}) {
  if (!(tab in tabs)) notFound();
  const user = await currentUser();
  const season = await db.season.findUnique({
    where: { id },
    include: {
      series: { include: { seasons: { orderBy: { number: "asc" } } } },
      episodes: { orderBy: { number: "asc" } },
    },
  });
  if (!season) notFound();
  const [
    mine,
    progress,
    collections,
    reviews,
    ownReview,
    ratingGroups,
    statusGroups,
    syncJobs,
  ] = await Promise.all([
    user
      ? db.collection.findUnique({
          where: { userId_seasonId: { userId: user.id, seasonId: id } },
        })
      : Promise.resolve(null),
    user
      ? db.progress.findMany({
          where: { userId: user.id, episode: { seasonId: id } },
        })
      : Promise.resolve([]),
    db.collection.findMany({
      where: { seasonId: id, private: false, user: publicEvaluationUser },
      include: { user: { select: { id: true, username: true } } },
      orderBy: { updatedAt: "desc" },
      take: 200,
    }),
    publicReviews(id),
    user
      ? db.review.findUnique({
          where: { userId_seasonId: { userId: user.id, seasonId: id } },
        })
      : Promise.resolve(null),
    db.collection.groupBy({
      by: ["rating"],
      where: { seasonId: id, private: false, user: publicEvaluationUser, rating: { not: null } },
      _count: { _all: true },
    }),
    db.collection.groupBy({
      by: ["status"],
      where: { seasonId: id, private: false },
      _count: { _all: true },
    }),
    db.catalogJob.findMany({
      where: { sourceId: season.sourceId, kind: { in: ["season-sync", "season-discovery"] }, status: { not: "DONE" } },
      select: { status: true, error: true },
    }),
  ]);
  const syncing = syncJobs.some(j => j.status === "PENDING" || j.status.startsWith("RUNNING:"));
  const ratingCount = ratingGroups.reduce((n, g) => n + g._count._all, 0);
  const avg = ratingCount
    ? (
        ratingGroups.reduce((n, g) => n + (g.rating || 0) * g._count._all, 0) /
        ratingCount
      ).toFixed(1)
    : "—";
  const watched = progress.filter((p) => p.watched).length;
  const metadata = season.metadata as {
    category?: string[];
    celebrities?: Record<string, string>[];
  };
  return (
    <>
      <div className="subject-title">
        <h1>
          <Link href={`/subject/${id}`}>{season.title}</Link> <span>短剧</span>
        </h1>
      </div>
      <nav className="tabs" aria-label="条目导航">
        {Object.entries(tabs).map(([key, name]) => (
          <Link
            key={key}
            className={tab === key ? "active" : ""}
            href={`/subject/${id}${key === "overview" ? "" : `/${key}`}`}
          >
            {name}
          </Link>
        ))}
      </nav>
      <div className="subject-layout">
        <aside className="subject-info">
          <Cover season={season} />
          <dl>
            <dt>剧名</dt>
            <dd>{season.title}</dd>
            <dt>集数</dt>
            <dd>{season.episodeCount || "暂无"}</dd>
            <dt>制作方</dt>
            <dd>{season.producer || "暂无"}</dd>
            <dt>状态</dt>
            <dd>{season.sourceStatus || "暂无"}</dd>
            <dt>所属系列</dt>
            <dd>
              <Link href={`/series/${season.seriesId}`}>
                {season.series.title}
              </Link>
            </dd>
            <dt>最近同步</dt>
            <dd>
              <Time date={season.syncedAt} />
            </dd>
          </dl>
          {season.syncError ? (
            <p className="error">{season.syncError}</p>
          ) : null}
          {user ? (
            <Form command="import">
              <Hidden name="sourceId" value={season.sourceId} />
              <button className="text-button">重新同步元数据</button>
            </Form>
          ) : null}
        </aside>
        <main className="subject-main">
          {syncing ? (
            <div className="catalog-state" role="status">
              当前短剧已收录，资料补全及关联季度正在后台同步。可以先记录追剧；页面会自动刷新。
              <SyncRefresh />
            </div>
          ) : syncJobs.some(j => j.status === "FAILED") ? (
            <p className="error" role="alert">后台同步未完成，已有条目和个人记录已保留。可点击“重新同步元数据”重试。</p>
          ) : null}
          {tab === "overview" || tab === "relations" ? <OriginalRelations seasonIds={[id]} editable/> : null}
          {tab === "overview" ? (
            <>
              <Section
                title="章节进度"
                aside={<Link href={`/subject/${id}/episodes`}>全部章节 →</Link>}
              >
                <ProgressGrid
                  episodes={season.episodes}
                  progress={progress}
                  interactive={Boolean(user)}
                />
                {user ? (
                  <p className="progress-caption">
                    已看 {watched} / {season.episodeCount} 集 ·
                    点击格子标记或撤销看过，点击“章节”进入单集吐槽。
                  </p>
                ) : null}
              </Section>
              <Section title="简介">
                <div className="prose">{season.summary || "暂无简介"}</div>
              </Section>
              {metadata.category?.length ? (
                <div className="tags">
                  {metadata.category.map((t) => (
                    <span key={t}>{t}</span>
                  ))}
                </div>
              ) : null}
              <Section
                title="关联季度"
                aside={
                  <Link href={`/series/${season.seriesId}`}>系列与订阅 →</Link>
                }
              >
                {season.series.seasons.length > 1 ? (
                  <div className="related-list">
                    {season.series.seasons
                      .filter((s) => s.id !== id)
                      .map((s) => (
                        <Link href={`/subject/${s.id}`} key={s.id}>
                          <Cover season={s} small />
                          <span>
                            {s.title}
                            <small>第 {s.number} 季</small>
                          </span>
                        </Link>
                      ))}
                  </div>
                ) : (
                  <p className="muted">暂无已确认的其他季度。</p>
                )}
              </Section>
              {metadata.celebrities?.length ? (
                <Section title="演员">
                  {metadata.celebrities.slice(0, 8).map((c, i) => (
                    <p key={i}>
                      {c["演员"] || "暂无"}{" "}
                      <span className="muted">饰 {c["角色"] || "暂无"}</span>
                    </p>
                  ))}
                </Section>
              ) : null}
            </>
          ) : null}
          {tab === "episodes" ? (
            <Section title="本篇">
              {season.episodes.length ? (
                season.episodes.map((e) => {
                  const p = progress.find((p) => p.episodeId === e.id);
                  return (
                    <article className="episode-row" key={e.id}>
                      <span
                        className={`episode-number ${p?.watched ? "watched" : ""}`}
                      >
                        {String(e.number).padStart(2, "0")}
                      </span>
                      <div>
                        <h3>
                          <Link href={`/ep/${e.id}`}>
                            {e.title || `第 ${e.number} 集`}
                          </Link>
                        </h3>
                        <p className="muted">
                          时长：
                          {e.duration
                            ? `${Math.floor(e.duration / 60)}分${e.duration % 60}秒`
                            : "暂无"}
                          {p?.comment ? ` · 我的吐槽：${p.comment}` : ""}
                        </p>
                      </div>
                      {user ? (
                        <Form command="progress">
                          <Hidden name="episodeId" value={e.id} />
                          <Hidden name="watched" value={!p?.watched} />
                          <button>{p?.watched ? "撤销看过" : "看过"}</button>
                        </Form>
                      ) : null}
                    </article>
                  );
                })
              ) : (
                <Empty>暂无分集。</Empty>
              )}
            </Section>
          ) : null}
          {tab === "relations" ? (
            <Section title="关联作品">
              <Link href={`/series/${season.seriesId}`}>
                查看 {season.series.title} 系列 →
              </Link>
              {season.series.seasons.map((s) => (
                <p key={s.id}>
                  第 {s.number} 季 ·{" "}
                  <Link href={`/subject/${s.id}`}>{s.title}</Link>
                </p>
              ))}
            </Section>
          ) : null}
          {tab === "comments" || tab === "overview" ? (
            <Section
              title="吐槽箱"
              aside={
                tab === "overview" ? (
                  <Link href={`/subject/${id}/comments`}>全部吐槽 →</Link>
                ) : null
              }
            >
              {collections
                .filter((c) => c.comment)
                .slice(0, tab === "overview" ? 5 : 100)
                .map((c) => (
                  <article className="comment-row" key={c.id}>
                    <Link
                      className="avatar"
                      href={`/user/${encodeURIComponent(c.user.username)}`}
                    >
                      {c.user.username.slice(0, 1)}
                    </Link>
                    <div>
                      <Link
                        href={`/user/${encodeURIComponent(c.user.username)}`}
                      >
                        {c.user.username}
                      </Link>
                      <span className="muted">
                        {" "}
                        · {statuses[c.status]}
                        {c.rating ? ` · ${c.rating} 分` : ""}
                      </span>
                      <p className="prose">{c.comment}</p>
                      <small className="muted">
                        <Time date={c.updatedAt} />
                      </small>
                    </div>
                  </article>
                ))}
              {!collections.some((c) => c.comment) ? (
                <p className="muted">还没有公开吐槽。</p>
              ) : null}
              {mine?.private && mine.comment ? (
                <div className="private-note">我的私密吐槽：{mine.comment}</div>
              ) : null}
            </Section>
          ) : null}
          {tab === "reviews" ? (
            <>
              <Section title="评论">
                {reviews.map((r) => (
                  <article className="review-row" key={r.id}>
                    <h3>
                      <Link href={`/review/${r.id}`}>{r.title}</Link>
                    </h3>
                    <p className="muted">
                      {r.user.username} · <Time date={r.updatedAt} />
                    </p>
                    <p>
                      {r.body.slice(0, 180)}
                      {r.body.length > 180 ? "…" : ""}
                    </p>
                  </article>
                ))}
                {!reviews.length ? (
                  <p className="muted">还没有公开长评。</p>
                ) : null}
              </Section>
              {user ? (
                <Section
                  title={ownReview ? "修改我的长评" : "我来评论这部短剧"}
                >
                  <Form command="review">
                    <Hidden name="seasonId" value={id} />
                    <label>
                      标题
                      <input
                        name="title"
                        maxLength={120}
                        required
                        defaultValue={ownReview?.title}
                      />
                    </label>
                    <label>
                      正文
                      <textarea
                        name="body"
                        rows={12}
                        maxLength={30000}
                        required
                        defaultValue={ownReview?.body}
                      />
                    </label>
                    <p className="muted">长评可见性随这部剧的收藏及账户评价隐私设置。</p>
                    <button className="primary">保存长评</button>
                  </Form>
                </Section>
              ) : (
                <Link href="/account">登录后写评论 →</Link>
              )}
            </>
          ) : null}
        </main>
        <aside className="subject-collection">
          <div className="collect-box">
            <h2>收藏盒</h2>
            {user ? (
              <>
                <p className="my-status">
                  {mine
                    ? `我${statuses[mine.status]}这部短剧`
                    : "还没有收藏这部短剧"}
                </p>
                {mine?.rating ? (
                  <p className="my-rating">
                    我的评分 <strong>{mine.rating}</strong> / 10
                  </p>
                ) : null}
                {mine?.private ? (
                  <p className="muted">此收藏仅自己可见</p>
                ) : null}
                <CollectionEditor seasonId={id} collection={mine} />
              </>
            ) : (
              <Link className="button primary" href="/account">
                登录后收藏
              </Link>
            )}
            <div className="rating-summary">
              <strong>{avg}</strong>
              <span>{ratingCount} 人评分</span>
            </div>
            <div className="rating-chart" aria-label="公开评分分布">
              {Array.from({ length: 10 }, (_, i) => {
                const n = i + 1,
                  count =
                    ratingGroups.find((g) => g.rating === n)?._count._all || 0;
                return (
                  <div key={n} title={`${n} 分：${count} 人`}>
                    <i
                      style={{
                        height: `${ratingCount ? Math.max(2, (count / ratingCount) * 75) : 2}px`,
                      }}
                    />
                    <span>{n}</span>
                  </div>
                );
              })}
            </div>
            <p className="muted">只统计公开收藏中的评分</p>
          </div>
          <Section title="谁在看这部短剧">
            {Object.entries(statuses).map(([k, v]) => (
              <p className="collection-count" key={k}>
                <span>{v}</span>
                <b>
                  {statusGroups.find((g) => g.status === k)?._count._all || 0}
                </b>
              </p>
            ))}
          </Section>
          <Link href={`/series/${season.seriesId}`}>订阅系列新季度 →</Link>
        </aside>
      </div>
    </>
  );
}
