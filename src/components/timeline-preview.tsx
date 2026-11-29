import Link from "next/link";
import { getTimeline } from "@/lib/timeline";
import { Time } from "./ui";

export default async function TimelinePreview({
  owner,
  viewerId,
}: {
  owner: { id: string; username: string };
  viewerId?: string;
}) {
  const { events } = await getTimeline(owner.id, viewerId);
  return (
    <section className="profile-timeline-preview" aria-label="最近的时间胶囊">
      <div className="profile-section-heading">
        <h2>时间胶囊</h2>
        <Link href={`/user/${encodeURIComponent(owner.username)}/timeline`}>
          查看全部 →
        </Link>
      </div>
      {events.length ? (
        events.slice(0, 5).map((event) => {
          const target = event.season || event.novel;
          return (
            <article className="timeline-event" key={event.id}>
              <div className="timeline-dot" />
              <div className="timeline-event-body">
                <p>
                  <strong>{owner.username}</strong> {event.label}
                  {target ? (
                    <>
                      {" "}
                      <Link
                        href={
                          event.season
                            ? `/subject/${target.id}`
                            : `/novel/${target.id}`
                        }
                      >
                        {target.title}
                      </Link>
                    </>
                  ) : null}
                  {event.rating ? (
                    <span className="timeline-score"> · {event.rating} 分</span>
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
              </div>
            </article>
          );
        })
      ) : (
        <p className="muted">还没有可显示的动态。</p>
      )}
    </section>
  );
}
