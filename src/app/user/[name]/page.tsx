import ProfileHeader from "@/components/profile-header";
import TimelinePreview from "@/components/timeline-preview";
import NovelProfile from "@/components/novel-profile";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { db } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { statuses } from "@/lib/rules";
import {
  getProfileCollections,
  profileOptions,
  profileName,
  profileStatusOrder,
  type ProfileFilter,
  type ProfileSort,
} from "@/lib/profile";
import { CollectionEditor, Cover, Empty, Time } from "@/components/ui";

type Props = {
  params: Promise<{ name: string }>;
  searchParams: Promise<{
    status?: string;
    sort?: string;
    page?: string;
    type?: string;
  }>;
};
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: `${profileName((await params).name)} 的收藏` };
}
function Rating({
  value,
  isOwner,
  hidden,
}: {
  value: number | null;
  isOwner: boolean;
  hidden: boolean;
}) {
  return (
    <div
      className="profile-rating"
      aria-label={
        value
          ? `${isOwner ? "我的" : "个人"}评分 ${value} 分，满分 10 分`
          : hidden
            ? "评分私密"
            : "暂未评分"
      }
    >
      {value ? (
        <>
          <span className="rating-stars" aria-hidden="true">
            <span>★★★★★★★★★★</span>
            <span style={{ width: `${value * 10}%` }}>★★★★★★★★★★</span>
          </span>
          <strong>{value}</strong>
          <span className="muted">分</span>
        </>
      ) : (
        <span className="muted">{hidden ? "评分私密" : "暂未评分"}</span>
      )}
    </div>
  );
}
export default async function UserPage({ params, searchParams }: Props) {
  const [{ name: rawName }, input, viewer] = await Promise.all([
    params,
    searchParams,
    currentUser(),
  ]);
  const name = profileName(rawName);
  const owner = await db.user.findUnique({
    where: { username: name },
    select: { id: true, username: true, createdAt: true, bio: true },
  });
  if (!owner) notFound();
  if (input.type === "novel")
    return <NovelProfile owner={owner} viewerId={viewer?.id} input={input} />;
  const isOwner = viewer?.id === owner.id;
  const options = profileOptions(input);
  const profile = await getProfileCollections(owner.id, viewer?.id, options);
  const root = `/user/${encodeURIComponent(owner.username)}`;
  const url = (
    status?: ProfileFilter,
    sort: ProfileSort = options.sort,
    page = 1,
  ) => {
    const query = new URLSearchParams();
    if (status) query.set("status", status);
    if (sort !== "updated") query.set("sort", sort);
    if (page > 1) query.set("page", String(page));
    return `${root}${query.size ? `?${query}` : ""}`;
  };
  return (
    <div className="profile-page">
      <ProfileHeader owner={owner} isOwner={isOwner} />
      <div className="profile-heading">
        <h2>短剧收藏</h2>
        <span>
          {isOwner
            ? "我的故事清单，和看过之后的感受。"
            : "这里展示公开的收藏、评分和评价。"}
        </span>
        {isOwner ? <Link href="/search">添加短剧 →</Link> : null}
      </div>
      <nav className="tabs profile-tabs" aria-label="收藏状态分类">
        <Link
          className={!options.status ? "active" : ""}
          aria-current={!options.status ? "page" : undefined}
          href={url()}
        >
          概览
        </Link>
        {profileStatusOrder.map((status) => (
          <Link
            key={status}
            className={options.status === status ? "active" : ""}
            aria-current={options.status === status ? "page" : undefined}
            href={url(status)}
          >
            {statuses[status]} <span>{profile.counts[status]}</span>
          </Link>
        ))}
        <Link
          className={options.status === "ALL" ? "active" : ""}
          aria-current={options.status === "ALL" ? "page" : undefined}
          href={url("ALL")}
        >
          全部 <span>{profile.total}</span>
        </Link>
      </nav>
      <div className="profile-layout">
        <main>
          <div className="profile-toolbar">
            <h2>
              {options.status
                ? `${owner.username}${options.status === "ALL" ? "的全部收藏" : `${statuses[options.status]}的短剧`}`
                : "收藏概览"}
              <small>
                {options.status
                  ? `${profile.filteredTotal} 部`
                  : `${profile.total} 部短剧`}
              </small>
            </h2>
            <nav aria-label="收藏排序">
              <span>排序：</span>
              {(
                [
                  ["updated", "最近更新"],
                  ["rating", "评分"],
                  ["title", "名称"],
                ] as const
              ).map(([key, label]) => (
                <Link
                  href={url(options.status, key)}
                  key={key}
                  className={options.sort === key ? "selected" : ""}
                  aria-current={options.sort === key ? "true" : undefined}
                >
                  {label}
                </Link>
              ))}
            </nav>
          </div>
          {profile.total ? (
            profile.sections.map((section) => (
              <section
                className="profile-section"
                key={section.status}
                aria-label={
                  section.status === "ALL"
                    ? "全部收藏"
                    : `${statuses[section.status]}的短剧`
                }
              >
                {!options.status ? (
                  <div className="profile-section-heading">
                    <h3>
                      {statuses[section.status as keyof typeof statuses]}
                      <span>
                        {
                          profile.counts[
                            section.status as keyof typeof statuses
                          ]
                        }
                      </span>
                    </h3>
                    {profile.counts[section.status as keyof typeof statuses] >
                    4 ? (
                      <Link href={url(section.status)}>查看全部 →</Link>
                    ) : null}
                  </div>
                ) : null}
                {section.items.length ? (
                  section.items.map((item) => (
                    <article
                      className="profile-collection-row"
                      key={item.id}
                      data-season-id={item.seasonId}
                    >
                      <Link
                        className="profile-cover-link"
                        href={`/subject/${item.seasonId}`}
                      >
                        <Cover season={item.season} small />
                      </Link>
                      <div className="profile-row-body">
                        <div className="profile-row-title">
                          <h3>
                            <Link href={`/subject/${item.seasonId}`}>
                              {item.season.title}
                            </Link>
                          </h3>
                          {item.private ? (
                            <span className="profile-private">仅自己可见</span>
                          ) : null}
                        </div>
                        <p className="profile-season-meta">
                          {item.season.episodeCount || "暂无"} 集 <span>/</span>{" "}
                          {item.season.producer || "制作方暂无"}
                        </p>
                        <div className="profile-watch-line">
                          <span
                            className={`watch-state watch-state-${item.status.toLowerCase()}`}
                          >
                            {statuses[item.status]}
                          </span>
                          <span>
                            已看 <b>{item.watched}</b> /{" "}
                            {item.season.episodeCount || "?"} 集
                          </span>
                          <span
                            className="profile-progress-track"
                            aria-hidden="true"
                          >
                            <i
                              style={{
                                width: `${item.season.episodeCount ? Math.min(100, (item.watched / item.season.episodeCount) * 100) : 0}%`,
                              }}
                            />
                          </span>
                        </div>
                        <Rating
                          value={item.rating}
                          isOwner={isOwner}
                          hidden={profile.evaluationsPrivate}
                        />
                        {item.comment ? (
                          <p className="profile-short-review">{item.comment}</p>
                        ) : null}
                        {item.review ? (
                          <div className="profile-long-review">
                            <Link href={`/review/${item.review.id}`}>
                              长评 · {item.review.title}
                            </Link>
                            <p>
                              {item.review.body.slice(0, 120)}
                              {item.review.body.length > 120 ? "…" : ""}
                            </p>
                          </div>
                        ) : !item.comment ? (
                          <p className="profile-no-review">
                            {profile.evaluationsPrivate
                              ? "评价仅本人可见"
                              : "还没有写评价"}
                          </p>
                        ) : null}
                        <div className="profile-row-footer">
                          <span>
                            更新于 <Time date={item.updatedAt} />
                          </span>
                          <Link href={`/subject/${item.seasonId}/episodes`}>
                            {isOwner ? "管理收视进度" : "章节列表"}
                          </Link>
                        </div>
                      </div>
                      {isOwner ? (
                        <div className="profile-row-tools">
                          <CollectionEditor
                            seasonId={item.seasonId}
                            collection={item}
                          />
                        </div>
                      ) : null}
                    </article>
                  ))
                ) : (
                  <p className="profile-section-empty">
                    {options.status
                      ? "这个分类下还没有收藏。"
                      : `还没有${statuses[section.status as keyof typeof statuses]}的短剧。`}
                  </p>
                )}
              </section>
            ))
          ) : (
            <Empty>
              {isOwner ? (
                <>
                  <Link href="/search">搜索一部喜欢的短剧</Link>
                  ，把它放进你的收藏吧。
                </>
              ) : (
                "还没有公开的短剧收藏。"
              )}
            </Empty>
          )}
          {options.status && profile.pageCount > 1 ? (
            <nav
              className="pagination profile-pagination"
              aria-label="收藏分页"
            >
              {profile.page > 1 ? (
                <Link
                  href={url(options.status, options.sort, profile.page - 1)}
                >
                  ← 上一页
                </Link>
              ) : (
                <span />
              )}
              <span>
                第 {profile.page} / {profile.pageCount} 页
              </span>
              {profile.page < profile.pageCount ? (
                <Link
                  href={url(options.status, options.sort, profile.page + 1)}
                >
                  下一页 →
                </Link>
              ) : (
                <span />
              )}
            </nav>
          ) : null}
          {!options.status ? (
            <TimelinePreview owner={owner} viewerId={viewer?.id} />
          ) : null}
        </main>
        <aside className="profile-sidebar">
          <section>
            <h2>收藏统计</h2>
            <p className="profile-total">
              <strong>{profile.total}</strong>
              <span>部短剧</span>
            </p>
            <div className="profile-status-chart" aria-hidden="true">
              {profileStatusOrder.map((status) => (
                <i
                  key={status}
                  className={`segment-${status.toLowerCase()}`}
                  style={{
                    width: `${profile.total ? (profile.counts[status] / profile.total) * 100 : 0}%`,
                  }}
                />
              ))}
            </div>
            <ul>
              {profileStatusOrder.map((status) => (
                <li key={status}>
                  <Link href={url(status)}>
                    <i className={`segment-${status.toLowerCase()}`} />
                    {statuses[status]}
                    <b>{profile.counts[status]}</b>
                  </Link>
                </li>
              ))}
            </ul>
            <div className="profile-rating-stat">
              <strong>
                {profile.averageRating !== null
                  ? profile.averageRating.toFixed(1)
                  : "—"}
              </strong>
              <span>
                平均评分
                <br />
                <small>
                  {profile.evaluationsPrivate
                    ? "评分仅本人可见"
                    : `${profile.ratingCount} 部已评分`}
                </small>
              </span>
            </div>
            <p className="profile-privacy-note">
              {isOwner
                ? "仅你自己能看到私密收藏；访客只会看到公开的条目、数量和评分。"
                : "统计仅包含公开收藏。"}
            </p>
          </section>
          {isOwner ? (
            <Link className="profile-discover" href="/search">
              发现下一部想看的短剧 →
            </Link>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
