"use client";
import { useState } from "react";
import { Form, Hidden } from "./form";
export type LinkRow = {
  sourceId: string;
  title: string;
  number: number;
  seriesTitle: string;
  current: boolean;
  blocked: boolean;
  local: boolean;
  producer: string;
  image: string;
};
export default function SeriesLinker({
  rows,
  seriesId,
}: {
  rows: LinkRow[];
  seriesId: string;
}) {
  const [selected, setSelected] = useState<string[]>([]),
    [numbers, setNumbers] = useState<Record<string, number>>({});
  const selectable = rows.filter((r) => !r.blocked);
  const current = selected.filter((id) =>
    selectable.some((r) => r.sourceId === id),
  );
  return (
    <div className="series-linker">
      <div className="admin-bulk-bar">
        <label className="check">
          <input
            type="checkbox"
            aria-label="全选搜索作品"
            checked={
              !!selectable.length && current.length === selectable.length
            }
            onChange={(e) =>
              setSelected(
                e.target.checked ? selectable.map((r) => r.sourceId) : [],
              )
            }
          />
          全选本页
        </label>
        <span className="muted">
          已选 {current.length} 部；请核对季号，每次最多 50 部。
        </span>
      </div>
      {rows.map((row) => (
        <article className="candidate-row" key={row.sourceId}>
          {row.image && <img className="linker-local-image" src={row.image} alt={`${row.title} 本地剧照`} loading="lazy" onError={e => { e.currentTarget.style.display = "none"; }} />}
          <p className="muted">制作方：{row.producer || "缺失"}</p>
          <label className="check">
            <input
              type="checkbox"
              disabled={row.blocked}
              aria-label={`勾选作品 ${row.title}`}
              checked={current.includes(row.sourceId)}
              onChange={(e) =>
                setSelected(
                  e.target.checked
                    ? [...current, row.sourceId]
                    : current.filter((id) => id !== row.sourceId),
                )
              }
            />
            <strong>{row.title}</strong>
          </label>
          <p className="muted">
            {row.current
              ? "已在当前系列"
              : row.seriesTitle
                ? `当前属于：${row.seriesTitle}`
                : "尚未收录，将获取完整分集"}{" "}
            · {row.sourceId}
          </p>
          {row.blocked ? (
            <p className="error">已被管理员删除，请先恢复收录后再关联。</p>
          ) : (
            <label>
              季度编号
              <input
                aria-label={`${row.title} 的关联季号`}
                type="number"
                min={1}
                max={99}
                value={numbers[row.sourceId] ?? row.number}
                onChange={(e) =>
                  setNumbers({
                    ...numbers,
                    [row.sourceId]: Number(e.target.value),
                  })
                }
              />
            </label>
          )}
        </article>
      ))}
      {!rows.length ? (
        <p className="muted">没有搜索结果，试试更短的关键词。</p>
      ) : null}
      <Form
        command="admin.series.attach"
        confirm="将勾选作品关联到选定系列，并按填写的季号排序。已有个人记录保留，不补发通知。确认继续？"
      >
        <Hidden name="seriesId" value={seriesId} />
        <Hidden
          name="items"
          value={JSON.stringify(
            current.map((id) => ({
              id,
              number:
                numbers[id] ?? rows.find((r) => r.sourceId === id)!.number,
            })),
          )}
        />
        <button
          className="primary"
          disabled={!current.length || current.length > 50}
        >
          关联勾选作品到此系列
        </button>
      </Form>
    </div>
  );
}
