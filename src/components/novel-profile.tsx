import { evaluationsHidden, redactEvaluation } from "@/lib/evaluation-privacy";
import ProfileHeader from "./profile-header";
import TimelinePreview from "./timeline-preview";
import Link from "next/link";
import { db } from "@/lib/db";
import { readingStatuses } from "@/lib/fanqie-rules";
import { profileOptions } from "@/lib/profile";
import { NovelCollectionEditor, NovelRow } from "./novel-ui";
import { Section } from "./ui";

export default async function NovelProfile({
  owner,
  viewerId,
  input,
}: {
  owner: { id: string; username: string; bio: string; createdAt: Date };
  viewerId?: string;
  input: { status?: string; sort?: string; page?: string };
}) {
  const mine = owner.id === viewerId,
    { status, sort, page: requested } = profileOptions(input);
  const hidden = await evaluationsHidden(owner.id, viewerId);
  const scope = { userId: owner.id, ...(mine ? {} : { private: false }) };
  const filtered = {
    ...scope,
    ...(status && status !== "ALL" ? { status } : {}),
  };
  const [counts, total] = await Promise.all([
    db.novelCollection.groupBy({
      by: ["status"],
      where: scope,
      _count: { _all: true },
    }),
    db.novelCollection.count({ where: filtered }),
  ]);
  const pages = Math.max(1, Math.ceil(total / 20)),
    page = Math.min(requested, pages);
  const rawRows = await db.novelCollection.findMany({
    where: filtered,
    include: { novel: true },
    orderBy:
      sort === "rating" && !hidden
        ? [{ rating: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }]
        : sort === "title"
          ? [{ novel: { title: "asc" } }, { id: "asc" }]
          : [{ updatedAt: "desc" }, { id: "asc" }],
    take: 20,
    skip: (page - 1) * 20,
  });
  const rows = rawRows.map((row) => redactEvaluation(row, hidden));
  const ids = rows.map((r) => r.novelId);
  const [progress, reviews] = await Promise.all([
    db.novelProgress.groupBy({
      by: ["chapterId"],
      where: {
        userId: owner.id,
        read: true,
        chapter: { novelId: { in: ids } },
      },
      _count: { _all: true },
    }),
    hidden
      ? Promise.resolve([])
      : db.novelReview.findMany({
          where: { userId: owner.id, novelId: { in: ids } },
          select: { id: true, novelId: true, title: true, body: true },
        }),
  ]);
  const chapterIds = progress.map((p) => p.chapterId),
    chapters = await db.novelChapter.findMany({
      where: { id: { in: chapterIds } },
      select: { novelId: true },
    });
  const totals = new Map<string, number>();
  for (const c of chapters)
    totals.set(c.novelId, (totals.get(c.novelId) || 0) + 1);
  const root = `/user/${encodeURIComponent(owner.username)}`;
  const url = (s = status, p = 1, order = sort) =>
    `${root}?${new URLSearchParams({ type: "novel", ...(s ? { status: s } : {}), sort: order, page: String(p) })}`;
  return (
    <div className="profile-page">
      <ProfileHeader owner={owner} isOwner={mine} active="novel" />
      <nav className="tabs profile-tabs">
        <Link
          className={!status || status === "ALL" ? "active" : ""}
          href={url("ALL")}
        >
          全部
        </Link>
        {Object.entries(readingStatuses).map(([k, v]) => (
          <Link
            className={status === k ? "active" : ""}
            key={k}
            href={url(k as keyof typeof readingStatuses)}
          >
            {v} · {counts.find((c) => c.status === k)?._count._all || 0}
          </Link>
        ))}
      </nav>
      <p className="profile-sort">
        排序：<Link href={url(status, 1, "updated")}>最近更新</Link> ·{" "}
        <Link href={url(status, 1, "rating")}>评分</Link> ·{" "}
        <Link href={url(status, 1, "title")}>名称</Link>
      </p>
      <Section title={`小说收藏 · ${total}`}>
        {rows.length ? (
          rows.map((c) => {
            const review = reviews.find((r) => r.novelId === c.novelId);
            return (
              <NovelRow key={c.id} novel={c.novel}>
                <p className="muted">
                  {readingStatuses[c.status]} · 已读{" "}
                  {totals.get(c.novelId) || 0} / {c.novel.chapterCount} 章{" "}
                  {c.private ? "· 私密" : ""} ·{" "}
                  {hidden ? "评分私密" : c.rating ? `${c.rating} 分` : "未评分"}
                </p>
                <p className="prose">{c.comment}</p>
                {review ? (
                  <p>
                    <Link href={`/novel-review/${review.id}`}>
                      {review.title}
                    </Link>{" "}
                    · {review.body.slice(0, 100)}
                  </p>
                ) : null}
                {mine ? (
                  <NovelCollectionEditor novelId={c.novelId} collection={c} />
                ) : null}
              </NovelRow>
            );
          })
        ) : (
          <p className="muted">这个分类还没有小说。</p>
        )}
      </Section>
      <div className="pagination">
        {page > 1 ? <Link href={url(status, page - 1)}>← 上一页</Link> : null}
        <span>
          {page} / {pages}
        </span>
        {page < pages ? (
          <Link href={url(status, page + 1)}>下一页 →</Link>
        ) : null}
      </div>
      {!status ? <TimelinePreview owner={owner} viewerId={viewerId} /> : null}
    </div>
  );
}
