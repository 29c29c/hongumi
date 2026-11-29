import Link from "next/link";
import { db } from "@/lib/db";
import { Time } from "./ui";
import AdminSection from "./admin-section";
import { Form, Hidden } from "./form";

export default async function CatalogAdmin() {
  const [jobs, counts] = await Promise.all([
    db.catalogJob.findMany({
      where: { status: { not: "DONE" } },
      orderBy: { updatedAt: "desc" },
      take: 50,
    }),
    db.catalogJob.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  return (
    <AdminSection title="小说与改编剧后台收录">
      <p className="muted">
        {counts
          .map(
            (c) =>
              `${c.status.startsWith("RUNNING:") ? "执行中" : c.status === "DONE" ? "已完成" : c.status === "FAILED" ? "失败" : "待处理"} ${c._count._all}`,
          )
          .join(" · ")}
      </p>
      {jobs.map((j) => (
        <article className="candidate-row" key={j.id}>
          <h3>
            {j.kind === "novel"
              ? "小说资料与目录"
              : j.kind === "mapping"
                ? "章节改编映射"
                : j.kind === "original"
                  ? "短剧原作补查"
                  : "关联剧完整收录"}{" "}
            · {j.sourceId}
          </h3>
          <p>
            {j.status.startsWith("RUNNING:")
              ? "执行中"
              : j.status === "FAILED"
                ? "失败"
                : "待处理"}{" "}
            · 已尝试 {j.attempts} 次 · <Time date={j.updatedAt} />
          </p>
          {j.error ? <p className="error">{j.error}</p> : null}
          {j.novelId ? (
            <Link href={`/novel/${j.novelId}`}>小说条目 →</Link>
          ) : null}
          {!j.status.startsWith("RUNNING:") ? (
            <Form command="admin.novel.retry">
              <Hidden name="id" value={j.id} />
              <button>重新排队</button>
            </Form>
          ) : null}
        </article>
      ))}
      {!jobs.length ? <p className="muted">没有待处理或失败任务。</p> : null}
    </AdminSection>
  );
}
