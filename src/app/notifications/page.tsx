import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { Form, Hidden } from "@/components/form";
import { Empty, Section, Time } from "@/components/ui";
export default async function Notifications() {
  const u = await currentUser();
  if (!u) redirect("/account");
  const [items, subscriptions] = await Promise.all([
    db.notification.findMany({
      where: { userId: u.id },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    db.subscription.findMany({
      where: { userId: u.id },
      include: { series: true },
    }),
  ]);
  return (
    <>
      <div className="page-heading">
        <h1>我的通知</h1>
        <Form command="notification.read">
          <button>全部标为已读</button>
        </Form>
      </div>
      <div className="two-columns">
        <main>
          <Section title="新季度提醒">
            {items.length ? (
              items.map((n) => (
                <article
                  className={`notification-row ${n.readAt ? "" : "unread"}`}
                  key={n.id}
                >
                  <h3>
                    <Link href={`/subject/${n.seasonId}`}>{n.title}</Link>
                  </h3>
                  <p className="muted">
                    <Time date={n.createdAt} />
                    {!n.readAt ? " · 未读" : ""}
                  </p>
                  {!n.readAt ? (
                    <Form command="notification.read">
                      <Hidden name="id" value={n.id} />
                      <button className="text-button">标记已读</button>
                    </Form>
                  ) : null}
                </article>
              ))
            ) : (
              <Empty>还没有新季度通知。可以在系列页订阅你喜欢的故事。</Empty>
            )}
          </Section>
        </main>
        <aside>
          <Section title="我订阅的系列">
            {subscriptions.length ? (
              subscriptions.map((s) => (
                <div className="subscription-row" key={s.id}>
                  <Link href={`/series/${s.seriesId}`}>{s.series.title}</Link>
                  <small className="muted">
                    上次检查：
                    <Time date={s.series.lastCheckedAt} />
                  </small>
                  {s.series.syncError ? (
                    <p className="error">{s.series.syncError}</p>
                  ) : null}
                </div>
              ))
            ) : (
              <p className="muted">尚未订阅系列。</p>
            )}
          </Section>
          <Link href="/settings">设置邮件提醒 →</Link>
        </aside>
      </div>
    </>
  );
}
