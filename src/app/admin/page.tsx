import CatalogEntries from "@/components/catalog-entries";
import CatalogAdmin from "@/components/catalog-admin";
import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { Section, Time } from "@/components/ui";
import { Form, Hidden } from "@/components/form";
export default async function Admin({
  searchParams,
}: {
  searchParams: Promise<{
    catalog?: string;
    catalogQ?: string;
    catalogPage?: string;
  }>;
}) {
  const u = await currentUser();
  if (u?.role !== "ADMIN") notFound();
  const [candidates, series, seasons, mail, jobs] = await Promise.all([
    db.seasonCandidate.findMany({
      where: { status: "PENDING" },
      include: { series: true },
      orderBy: { createdAt: "asc" },
      take: 100,
    }),
    db.series.findMany({
      where: { mergedIntoId: null },
      orderBy: { createdAt: "desc" },
      take: 200,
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
          <CatalogEntries input={await searchParams} />
          <CatalogAdmin />
          <Section title={`待审核季度 · ${candidates.length}`}>
            {!candidates.length ? (
              <p className="muted">暂无待审核候选。</p>
            ) : null}
            {candidates.map((c) => (
              <article className="candidate-row" key={c.id}>
                <h3>{c.title}</h3>
                <p>
                  拟关联至{" "}
                  <Link href={`/series/${c.seriesId}`}>{c.series.title}</Link> /
                  制作方：{c.producer || "暂无"}
                </p>
                <p className="muted">
                  {c.reason} · 来源 ID：{c.sourceId}
                </p>
                <div className="button-row">
                  <Form
                    command="admin.approve"
                    confirm="确定这是同系列的季度？确认后可能通知现有订阅者。"
                  >
                    <Hidden name="id" value={c.id} />
                    <label>
                      季度编号
                      <input
                        type="number"
                        name="number"
                        min={1}
                        max={99}
                        defaultValue={c.number}
                        required
                      />
                    </label>
                    <button className="primary">确认关联</button>
                  </Form>
                  <Form command="admin.reject">
                    <Hidden name="id" value={c.id} />
                    <button>拒绝</button>
                  </Form>
                </div>
              </article>
            ))}
          </Section>
          <Section title="纠正季度关联">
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
          </Section>
          <Section title="系列同步状态">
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
          </Section>
        </main>
        <aside>
          <Section title="生成邀请码">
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
          </Section>
          <Section title="邮件队列">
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
          </Section>
          <Section title="任务记录">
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
          </Section>
        </aside>
      </div>
    </>
  );
}
