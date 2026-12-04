import Link from "next/link";
import { db } from "@/lib/db";
import { coverKey } from "@/lib/cover-archive";
import { quarterTaskState } from "@/lib/quarter-control";
import type { RepairEvidence } from "@/lib/quarter-repair-rules";
import { Form, Hidden } from "./form";
import QuarterTaskPanel from "./quarter-task-panel";
import QuarterRepairReview, { type RepairMedia } from "./quarter-repair-review";
export default async function QuarterRepairManager({ input }: { input: { repairLevel?: string; repairPage?: string } }) {
  const level = ["HIGH", "REVIEW", "CONFLICT"].includes(input.repairLevel || "") ? input.repairLevel : undefined;
  const page = Math.max(0, Math.floor(Number(input.repairPage) || 0));
  const where = { status: "PENDING", ...(level ? { level } : {}) };
  const [state, repairs, total, logs] = await Promise.all([
    quarterTaskState(), db.quarterRepair.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 10, skip: Math.min(page, 10000) * 10 }),
    db.quarterRepair.count({ where }), db.quarterRepairLog.findMany({ orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  const ids = repairs.flatMap(r => (r.evidence as unknown as RepairEvidence).series.flatMap(s => s.seasons.map(x => x.id)));
  const seasons = await db.season.findMany({ where: { id: { in: ids } }, select: { id: true, cover: true, summary: true } });
  const assets = await db.coverAsset.findMany({ where: { id: { in: seasons.filter(s => s.cover).map(s => coverKey(s.cover)) }, bytes: { not: null } }, select: { id: true } });
  const available = new Set(assets.map(a => a.id));
  const media: RepairMedia = Object.fromEntries(seasons.map(s => [s.id, { image: s.cover && available.has(coverKey(s.cover)) ? `/api/covers/${coverKey(s.cover)}?local=1` : "", summary: s.summary }]));
  const href = (next: number) => `/admin?${new URLSearchParams({ panel: "series", repairLevel: level || "", repairPage: String(next) })}#quarter-repair`;
  return <section id="quarter-repair"><QuarterTaskPanel initial={state} />
    <h3>已收录季度 · 本地修复</h3>
    <p className="muted">扫描、图文审核与应用均只使用自己的数据库；未存档的剧照显示占位，不加载远程图片。关联后可撤销，个人记录保留。</p>
    <Form command="admin.quarter.scan"><button className="primary">扫描已收录季度（仅本地）</button></Form>
    <form action="/admin#quarter-repair" className="button-row"><Hidden name="panel" value="series" /><label>建议类型<select name="repairLevel" defaultValue={level || ""}><option value="">全部建议</option><option value="HIGH">高可信</option><option value="REVIEW">待人工判断</option><option value="CONFLICT">存在冲突</option></select></label><button>筛选建议</button></form>
    <p className="muted">共 {total} 组待处理建议 · 第 {page + 1} 页</p>
    <QuarterRepairReview rows={repairs.map(r => ({ id: r.id, level: r.level, reason: r.reason, targetId: r.targetId, evidence: r.evidence as unknown as RepairEvidence }))} media={media} />
    <div className="button-row">{page > 0 && <Link href={href(page - 1)}>上一页</Link>}{(page + 1) * 10 < total && <Link href={href(page + 1)}>下一页</Link>}</div>
    <details><summary>本地修复操作记录（最近 20 次）</summary>{logs.map(log => { const snapshot = log.after as unknown as { series: { id: string; title: string; mergedIntoId: string | null }[] }; return <article key={log.id} className="candidate-row"><strong>{snapshot.series.filter(s => !s.mergedIntoId).map(s => s.title).join(" / ") || "季度关联"}</strong><p className="muted">{log.createdAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })} · 操作者 {log.actorId} · {log.id}</p>{log.undoneAt ? <p>已撤销</p> : <Form command="admin.quarter.undo" confirm="确认撤销本组关联？若相关数据已被后续修改，将拒绝覆盖。"><Hidden name="id" value={log.id} /><button>撤销本次关联</button></Form>}</article>; })}{!logs.length && <p className="muted">暂无操作记录。</p>}</details>
  </section>;
}
