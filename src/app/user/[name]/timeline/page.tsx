import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { profileName } from "@/lib/profile";
import { getTimeline, timelineFilters } from "@/lib/timeline";
import ProfileHeader from "@/components/profile-header";
import { Form, Hidden } from "@/components/form";
import { Empty, Time } from "@/components/ui";
export default async function Timeline({
  params,
  searchParams,
}: {
  params: Promise<{ name: string }>;
  searchParams: Promise<{ filter?: string; page?: string }>;
}) {
  const [{ name }, query, viewer] = await Promise.all([
    params,
    searchParams,
    currentUser(),
  ]);
  const owner = await db.user.findUnique({
    where: { username: profileName(name) },
    select: { id: true, username: true, bio: true, createdAt: true },
  });
  if (!owner) notFound();
  const mine = owner.id === viewer?.id,
    root = `/user/${encodeURIComponent(owner.username)}/timeline`;
  const timeline = await getTimeline(
    owner.id,
    viewer?.id,
    query.filter,
    Number(query.page) || 1,
  );
  const url = (filter = timeline.filter, page = 1) =>
    `${root}?${new URLSearchParams({ filter, page: String(page) })}`;
  let lastDate = "";
  return (
    <div className="profile-page">
      <ProfileHeader owner={owner} isOwner={mine} active="timeline" />
      <div className="two-columns">
        <main>
          {mine ? (
            <section className="timeline-composer">
              <Form command="timeline.post">
                <label>
                  此刻的想法
                  <textarea
                    aria-label="此刻的想法"
                    name="body"
                    rows={3}
                    maxLength={2000}
                    required
                    placeholder="说说今天的故事…"
                  />
                </label>
                <div className="timeline-post-options">
                  <label className="check">
                    <input type="checkbox" name="private" />
                    仅自己可见
                  </label>
                  <button className="primary">发布吐槽</button>
                </div>
              </Form>
            </section>
          ) : null}
          <nav className="tabs" aria-label="时间胶囊分类">
            {Object.entries(timelineFilters).map(([key, label]) => (
              <Link
                key={key}
                className={timeline.filter === key ? "active" : ""}
                href={url(key)}
              >
                {label}
              </Link>
            ))}
          </nav>
          {timeline.events.length ? (
            timeline.events.map((event) => {
              const date = new Intl.DateTimeFormat("zh-CN", {
                  timeZone: "Asia/Shanghai",
                  dateStyle: "long",
                }).format(event.createdAt),
                showDate = date !== lastDate;
              lastDate = date;
              const target = event.season || event.novel,
                href = event.season
                  ? `/subject/${event.season.id}`
                  : event.novel
                    ? `/novel/${event.novel.id}`
                    : null;
              return (
                <div key={event.id}>
                  {showDate ? <h2 className="timeline-date">{date}</h2> : null}
                  <article className="timeline-event">
                    <div className="timeline-dot" />
                    <div className="timeline-event-body">
                      <p>
                        <strong>{owner.username}</strong> {event.label}
                        {target && href ? (
                          <>
                            {" "}
                            <Link href={href}>{target.title}</Link>
                          </>
                        ) : null}
                        {event.rating ? (
                          <span className="timeline-score">
                            {" "}
                            · {event.rating} 分
                          </span>
                        ) : null}
                        {event.private ? (
                          <span className="profile-private"> · 仅自己可见</span>
                        ) : null}
                      </p>
                      {event.body ? (
                        <p className="prose timeline-text">{event.body}</p>
                      ) : null}
                      <small className="muted">
                        <Time date={event.createdAt} />
                      </small>
                      {mine ? (
                        <Form
                          command="timeline.remove"
                          className="timeline-delete"
                          confirm="只删除这条动态，不影响收藏和进度。确定删除？"
                        >
                          <Hidden name="id" value={event.id} />
                          <button className="text-button">删除动态</button>
                        </Form>
                      ) : null}
                    </div>
                  </article>
                </div>
              );
            })
          ) : (
            <Empty>
              还没有可显示的动态。收藏、进度、评价与文字吐槽会记录在这里。
            </Empty>
          )}
          <nav className="pagination" aria-label="时间胶囊分页">
            {timeline.page > 1 ? (
              <Link href={url(timeline.filter, timeline.page - 1)}>
                ← 上一页
              </Link>
            ) : (
              <span />
            )}
            <span className="muted">{timeline.total} 条动态</span>
            {timeline.page < timeline.pages ? (
              <Link href={url(timeline.filter, timeline.page + 1)}>
                下一页 →
              </Link>
            ) : null}
          </nav>
        </main>
        <aside>
          <h2>时间胶囊</h2>
          <p className="muted">按日期收藏自己的足迹。</p>
          <p className="muted">
            私密动态和私密收藏的活动只对本人可见。未启用时间胶囊前的记录不会伪造成历史动态。
          </p>
        </aside>
      </div>
    </div>
  );
}
