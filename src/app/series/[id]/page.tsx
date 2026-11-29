import OriginalRelations from "@/components/original-relations";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { Section, SeasonRow, Time } from "@/components/ui";
import { Form, Hidden } from "@/components/form";
export default async function SeriesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params,
    u = await currentUser();
  const series = await db.series.findUnique({
    where: { id },
    include: {
      seasons: { orderBy: [{ number: "asc" }, { createdAt: "asc" }] },
    },
  });
  if (!series) notFound();
  if (series.mergedIntoId) redirect(`/series/${series.mergedIntoId}`);
  const sub = u
    ? await db.subscription.findUnique({
        where: { userId_seriesId: { userId: u.id, seriesId: id } },
      })
    : null;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>
            {series.title} <span className="title-type">系列</span>
          </h1>
          <p className="muted">每一个季度，都有自己的故事。</p>
        </div>
      </div>
      <div className="two-columns">
        <main>
          <OriginalRelations seasonIds={series.seasons.map((s) => s.id)} />
          <Section title="季度条目">
            {series.seasons.map((s) => (
              <SeasonRow season={s} key={s.id} meta={<p>第 {s.number} 季</p>} />
            ))}
          </Section>
        </main>
        <aside>
          <Section title="追更提醒">
            {u ? (
              <Form command="subscribe">
                <Hidden name="seriesId" value={id} />
                <Hidden name="enabled" value={!sub} />
                <p>
                  {sub
                    ? sub.baselineReady
                      ? "已订阅，新季度确认后将通知你。"
                      : "已订阅，后台正在建立已有季度基线，完成前不会补发历史提醒。"
                    : "订阅这个系列，等待下一个故事。"}
                </p>
                <button className={sub ? "" : "primary"}>
                  {sub ? "取消订阅" : "订阅新季度"}
                </button>
              </Form>
            ) : (
              <Link href="/account">登录后订阅 →</Link>
            )}
            <p className="muted">
              每天北京时间 00:00、06:00、12:00、18:00
              检查。首次订阅不会补发已有季度。
            </p>
            <p className="muted">
              上次检查：
              <Time date={series.lastCheckedAt} />
            </p>
            {series.syncError ? (
              <p className="error">
                检查未成功：{series.syncError}。这不代表没有新季度。
              </p>
            ) : null}
          </Section>
          <p className="muted">
            系列仅聚合季度。每季独立评分和评价，添加新季不会自动改变你的收藏。
          </p>
        </aside>
      </div>
    </>
  );
}
