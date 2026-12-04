import QuarterRepairManager from "@/components/quarter-repair-manager";
import { canonicalSeriesTitle, seasonTitleOrder } from "@/lib/rules";
import CandidateReview from "@/components/candidate-review";
import SeriesManager from "@/components/series-manager";
import CatalogEntries from "@/components/catalog-entries";
import CatalogAdmin from "@/components/catalog-admin";
import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { Time } from "@/components/ui";
import AdminSection from "@/components/admin-section";
import { Form, Hidden } from "@/components/form";
export default async function Admin({
  searchParams,
}: {
  searchParams: Promise<{
    catalog?: string;
    catalogQ?: string;
    catalogPage?: string;
    panel?: string;
    targetSeries?: string;
    seriesQ?: string;
    seriesOffset?: string;
    seriesMode?: string;
    repairLevel?: string;
    repairPage?: string;
  }>;
}) {
  const u = await currentUser();
  if (u?.role !== "ADMIN") notFound();
  const input = await searchParams;
  const [candidates, series, seasons, mail, jobs] = await Promise.all([
    db.seasonCandidate.findMany({
      where: { status: "PENDING" },
      include: { series: { include: { seasons: { select: { title: true, number: true } } } } },
      orderBy: { createdAt: "asc" },
      take: 50,
    }),
    db.series.findMany({
      where: { mergedIntoId: null },
      orderBy: { createdAt: "desc" },
    }),
    db.season.findMany({ orderBy: { createdAt: "desc" }, take: 200 }),
    db.mailJob.findMany({
      where: { sentAt: null },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
    db.jobRun.findMany({ orderBy: { startedAt: "desc" }, take: 10 }),
  ]);
  return (
    <>
      <div className="page-heading">
        <h1>管理后台</h1>
        <span className="muted">{u.username}</span>
      </div>
      <div className="two-columns">
        <main>
          <CatalogEntries input={input} />
          <CatalogAdmin />
          <AdminSection title={`待审核季度 · ${candidates.length}`}>
            <CandidateReview
              candidates={candidates.map((c) => ({
                id: c.id,
                title: c.title,
                seriesId: c.seriesId,
                seriesTitle: canonicalSeriesTitle(c.series.title, c.series.seasons),
                producer: c.producer,
                reason: c.reason,
                sourceId: c.sourceId,
                number: (c.data as { identity?: { index?: number } })?.identity?.index
                  || (seasonTitleOrder(c.title).numbered ? seasonTitleOrder(c.title).number : c.number) || 1,
              }))}
            />
          </AdminSection>
          <AdminSection title="纠正季度关联" open={input.panel === "series"}>
            <QuarterRepairManager input={input} />
            <SeriesManager
              series={series.map((s) => ({ id: s.id, title: s.title }))}
              input={input}
            />
            <details className="admin-single-move">
              <summary>单独调整一个已收录季度</summary>
              <Form command="admin.move">
                <label>
                  季条目
                  <select name="seasonId" required>
                    {seasons.map((s) => (
                      <option value={s.id} key={s.id}>
                        {s.title}（第 {s.number} 季）
                      </option>
                    ))}
                  </select>
                </label>
                <div className="form-columns">
                  <label>
                    目标系列
                    <select name="seriesId" required>
                      {series.map((s) => (
                        <option value={s.id} key={s.id}>
                          {s.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    季度编号
                    <input
                      type="number"
                      name="number"
                      min={1}
                      max={99}
                      defaultValue={1}
                      required
                    />
                  </label>
                </div>
                <p className="muted">
                  纠错保留个人记录，不补发提醒。先审核候选，再在这里修正编号。
                </p>
                <button>保存关联与编号</button>
              </Form>
            </details>
          </AdminSection>
          <AdminSection title="系列同步状态">
            {series.map((s) => (
              <article className="admin-series" key={s.id}>
                <Link href={`/series/${s.id}`}>{s.title}</Link>
                <span className="muted">
                  <Time date={s.lastCheckedAt} />
                </span>
                <Form command="admin.check">
                  <Hidden name="seriesId" value={s.id} />
                  <button>立即检查</button>
                </Form>
                {s.syncError ? <p className="error">{s.syncError}</p> : null}
              </article>
            ))}
          </AdminSection>
        </main>
        <aside>
          <AdminSection title="生成邀请码">
            <Form command="admin.invite">
              <label>
                可用次数
                <input
                  type="number"
                  name="maxUses"
                  min={1}
                  max={100}
                  defaultValue={1}
                />
              </label>
              <button className="primary">生成 7 天有效邀请码</button>
            </Form>
          </AdminSection>
          <AdminSection title="邮件队列">
            {!mail.length ? (
              <p className="muted">没有待发送或失败的邮件。</p>
            ) : null}
            {mail.map((m) => (
              <div className="mail-row" key={m.id}>
                <strong>{m.subject}</strong>
                <p className="muted">
                  {m.to} · 已尝试 {m.attempts} 次
                </p>
                <p>
                  {m.failedAt
                    ? "已停止重试"
                    : m.lastError
                      ? "等待重试"
                      : "等待发送"}
                </p>
                {m.lastError ? <p className="error">{m.lastError}</p> : null}
                {m.failedAt ? (
                  <Form command="admin.retry-mail">
                    <Hidden name="id" value={m.id} />
                    <button>重新投递</button>
                  </Form>
                ) : null}
              </div>
            ))}
          </AdminSection>
          <AdminSection title="任务记录">
            {jobs.map((j) => (
              <div key={j.key} className="mail-row">
                <strong>{j.key}</strong>
                <p className="muted">
                  <Time date={j.startedAt} />
                </p>
                <p>
                  {j.finishedAt
                    ? j.error
                      ? "完成，部分检查失败"
                      : "已完成"
                    : "执行中或上次中断"}
                </p>
                {j.error ? <p className="error">{j.error}</p> : null}
              </div>
            ))}
          </AdminSection>
        </aside>
      </div>
    </>
  );
}
