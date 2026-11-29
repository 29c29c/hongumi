"use client";
import { useState } from "react";
import Link from "next/link";
import { Form, Hidden } from "./form";
type Candidate = {
  id: string;
  title: string;
  seriesId: string;
  seriesTitle: string;
  producer: string;
  reason: string;
  sourceId: string;
  number: number;
};
export default function CandidateReview({
  candidates,
}: {
  candidates: Candidate[];
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [numbers, setNumbers] = useState<Record<string, number>>({});
  const current = selected.filter((id) => candidates.some((c) => c.id === id));
  return (
    <>
      {candidates.length ? (
        <div className="admin-bulk-bar">
          <label className="check">
            <input
              type="checkbox"
              aria-label="全选待审核季度"
              checked={current.length === candidates.length}
              onChange={(e) =>
                setSelected(e.target.checked ? candidates.map((c) => c.id) : [])
              }
            />
            全选本页
          </label>
          <span className="muted">
            已选 {current.length} 项，每次最多 50 项
          </span>
          <Form
            command="admin.candidates.bulk"
            confirm="确认批量处理勾选的候选？通过审核可能通知订阅者；拒绝后不再重复提交。"
          >
            <Hidden
              name="items"
              value={JSON.stringify(
                current.map((id) => ({
                  id,
                  number:
                    numbers[id] ?? candidates.find((c) => c.id === id)!.number,
                })),
              )}
            />
            <label>
              批量操作
              <select name="decision" aria-label="季度批量操作">
                <option value="reject">一键拒绝</option>
                <option value="approve">一键通过</option>
              </select>
            </label>
            <button disabled={!current.length || current.length > 50}>
              执行批量操作
            </button>
          </Form>
        </div>
      ) : (
        <p className="muted">暂无待审核候选。</p>
      )}
      {candidates.map((c) => (
        <article className="candidate-row" key={c.id}>
          <label className="check">
            <input
              type="checkbox"
              aria-label={`勾选候选 ${c.title}`}
              checked={current.includes(c.id)}
              onChange={(e) =>
                setSelected(
                  e.target.checked
                    ? [...current, c.id]
                    : current.filter((id) => id !== c.id),
                )
              }
            />
            <strong>{c.title}</strong>
          </label>
          <p>
            拟关联至 <Link href={`/series/${c.seriesId}`}>{c.seriesTitle}</Link>{" "}
            / 制作方：{c.producer || "暂无"}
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
                  aria-label={`${c.title} 的审核季号`}
                  min={1}
                  max={99}
                  required
                  value={numbers[c.id] ?? c.number}
                  onChange={(e) =>
                    setNumbers({ ...numbers, [c.id]: Number(e.target.value) })
                  }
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
    </>
  );
}
