"use client";
import { useState } from "react";
import Link from "next/link";
import { Form, Hidden } from "./form";
import { assessRepair, proposedNumber, type RepairEvidence } from "@/lib/quarter-repair-rules";
export type RepairRow = { id: string; level: string; reason: string; targetId: string; evidence: RepairEvidence };
export type RepairMedia = Record<string, { image: string; summary: string }>;
const levels: Record<string, string> = { HIGH: "高可信", REVIEW: "待人工判断", CONFLICT: "存在冲突" };
function RepairGroup({ row, media }: { row: RepairRow; media: RepairMedia }) {
  const seasons = row.evidence.series.flatMap(s => s.seasons);
  const [targetId, setTargetId] = useState(row.targetId);
  const [selected, setSelected] = useState(seasons.map(s => s.id));
  const [numbers, setNumbers] = useState<Record<string, number>>(Object.fromEntries(seasons.map(s => [s.id, proposedNumber(s)])));
  const items = selected.map(id => ({ id, number: numbers[id] }));
  const assessment = assessRepair(row.evidence, targetId, items);
  const movable = selected.some(id => seasons.find(s => s.id === id)?.seriesId !== targetId);
  const invalid = !movable || items.some(i => !Number.isInteger(i.number) || i.number < 1 || i.number > 99) || assessment.level === "CONFLICT";
  return <article className="repair-group">
    <h4>{row.evidence.series.map(s => s.title).join(" / ")} <span className={`repair-level ${row.level.toLowerCase()}`}>{levels[row.level]}</span></h4>
    <p>{row.reason}</p>
    <label>保留的目标系列<select aria-label="本组目标系列" value={targetId} onChange={e => setTargetId(e.target.value)}>{row.evidence.series.map(s => <option key={s.id} value={s.id}>{s.title} · {s.producer || "制作方缺失"} · {s.id}</option>)}</select></label>
    <p className={assessment.level === "CONFLICT" ? "error" : "muted"} role="status">当前选择：{assessment.reason}。可取消无关条目、修改目标或季号；冲突解决后才能应用。</p>
    <div className="repair-comparison">{row.evidence.series.map(series => <section className="repair-family" key={series.id}>
      <h5>{series.id === targetId ? "建议保留" : "当前系列"}：<Link href={`/series/${series.id}`}>{series.title}</Link></h5>
      <p className="muted">系列制作方：{series.producer || "缺失"} · {series.id}</p>
      {series.seasons.map(s => <div className="repair-season" key={s.id}>
        {media[s.id]?.image ? <a href={media[s.id].image} target="_blank" rel="noreferrer" aria-label={`放大 ${s.title} 的本地剧照`}><img src={media[s.id].image} alt={`${s.title} 本地剧照`} loading="lazy" /></a> : <div className="repair-no-image">暂无本地剧照</div>}
        <div><label className="check"><input type="checkbox" checked={selected.includes(s.id)} aria-label={`关联 ${s.title} ${s.sourceId}`} onChange={e => setSelected(prev => e.target.checked ? [...prev, s.id] : prev.filter(id => id !== s.id))} /><strong>{s.title}</strong></label>
          <p>制作方：{s.producer || "缺失"}<br />当前第 {s.number} 季{s.explicitNumber ? "（已确认编号）" : "（推断编号）"}</p>
          <p className="muted">来源 ID：{s.sourceId}<br />条目 ID：{s.id}<br />官方合集：{s.identity ? `${s.identity.albumId} · 第 ${s.identity.index} 季 · 类型 ${s.identity.contentType || "缺失"} / ${s.identity.aiType || "缺失"}` : "缺失"}</p>
          <label>关联季号<input aria-label={`${s.title} ${s.sourceId} 的修复季号`} type="number" min="1" max="99" value={numbers[s.id]} onChange={e => setNumbers(prev => ({ ...prev, [s.id]: Number(e.target.value) }))} /></label>
          {media[s.id]?.summary && <details><summary>已有简介</summary><p>{media[s.id].summary}</p></details>}
        </div>
      </div>)}
    </section>)}</div>
    <div className="button-row"><Form command="admin.quarter.apply" confirm="确认将选中条目按上述季号关联？保留个人记录，不补发通知。"><Hidden name="id" value={row.id} /><Hidden name="targetId" value={targetId} /><Hidden name="items" value={JSON.stringify(items)} /><button className="primary" disabled={invalid}>应用本组关联</button></Form>
      <Form command="admin.quarter.ignore"><Hidden name="id" value={row.id} /><button>不是同一作品／忽略本组</button></Form></div>
  </article>;
}
export default function QuarterRepairReview({ rows, media }: { rows: RepairRow[]; media: RepairMedia }) {
  const [selected, setSelected] = useState<string[]>([]);
  const high = rows.filter(r => r.level === "HIGH");
  const current = selected.filter(id => high.some(r => r.id === id));
  return <>{high.length > 0 && <div className="admin-bulk-bar"><label className="check"><input type="checkbox" checked={current.length === high.length} onChange={e => setSelected(e.target.checked ? high.map(r => r.id) : [])} />选中本页高可信建议</label><Form command="admin.quarter.bulk" confirm="确认批量应用选中的高可信建议？每组会重新校验；不会访问上游或补发通知。"><Hidden name="ids" value={JSON.stringify(current)} /><button disabled={!current.length}>批量应用 {current.length} 组高可信建议</button></Form></div>}
    {rows.map(row => <div key={row.id}>{row.level === "HIGH" && <label className="check"><input type="checkbox" aria-label={`批量选择 ${row.evidence.series.map(s => s.title).join(" / ")}`} checked={current.includes(row.id)} onChange={e => setSelected(prev => e.target.checked ? [...prev, row.id] : prev.filter(id => id !== row.id))} />选入高可信批量操作</label>}<RepairGroup row={row} media={media} /></div>)}{!rows.length && <p className="muted">暂无此类建议。点击本地扫描检查已收录条目。</p>}</>;
}
