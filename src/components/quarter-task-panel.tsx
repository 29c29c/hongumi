"use client";
import { useEffect, useState } from "react";
import { Form, Hidden } from "./form";
import type { quarterTaskState } from "@/lib/quarter-control";
const labels: Record<string, string> = { "season-sync": "资料与季度身份补全", "season-discovery": "续季发现", subscription: "订阅定期检查", baseline: "订阅基线检查", pending: "等待中", running: "处理中", retry: "等待重试", done: "成功", failed: "失败" };
export default function QuarterTaskPanel({ initial }: { initial: Awaited<ReturnType<typeof quarterTaskState>> }) {
  const [state, setState] = useState(initial), [error, setError] = useState("");
  useEffect(() => { setState(initial); }, [initial]);
  useEffect(() => {
    let active = true;
    const update = async () => {
      if (document.visibilityState !== "visible") return;
      try { const res = await fetch("/api/admin/quarter/status", { cache: "no-store" }); if (!res.ok) throw new Error("状态获取失败"); const data = await res.json(); if (active) { setState(data); setError(""); } }
      catch { if (active) setError("暂时无法刷新状态，请稍后重试"); }
    };
    const timer = setInterval(update, 5000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  return <section className="quarter-tasks" aria-label="后台季度任务">
    <div className="button-row"><h3>后台季度任务 · {state.status}</h3>
      <Form command="admin.quarter.control"><Hidden name="paused" value={!state.paused} /><button>{state.paused ? "继续上游季度任务" : "暂停上游季度任务"}</button></Form>
    </div>
    <p className="muted">{state.paused ? "已停止启动新的上游请求；已发出的请求结束后暂停，队列保留。" : "后台自动处理收录补全和订阅续季检查。"} 此开关不影响手动搜索、账号同步与收录，也不控制封面归档及小说任务。</p>
    <p>历史收录尚未排队：{state.unscheduled} 部 · 最近心跳：{state.heartbeatAt ? new Date(state.heartbeatAt).toLocaleString("zh-CN") : "暂无"}</p>
    {error && <p role="alert" className="error">{error}</p>}
    <div className="quarter-table"><table><thead><tr><th>阶段</th><th>等待</th><th>处理</th><th>重试</th><th>成功</th><th>失败</th></tr></thead><tbody>
      {state.groups.map(g => <tr key={g.kind}><th>{labels[g.kind]}</th>{["pending", "running", "retry", "done", "failed"].map(k => <td key={k}>{String(g[k as keyof typeof g] ?? 0)}</td>)}</tr>)}
    </tbody></table></div>
    <p className="muted">资料补全和续季发现是两个阶段。订阅检查已结束记录保留 7 天（修复撤销所需的基线记录除外），成功／失败数按保留记录统计，不是累计作品数。以下最多展示 50 条待办／失败任务。</p>
    <details><summary>查看剩余／失败任务（最多 50 条）</summary>{state.items.length ? state.items.map(j => <article className="candidate-row" key={j.id}><strong>{j.title}</strong> · {labels[j.kind]} · {labels[j.state]}<p className="muted">阶段：{j.phase || "等待领取"}{j.state === "retry" ? ` · 下次重试：${new Date(j.nextAt).toLocaleString("zh-CN")}` : ""}{j.lockedUntil && Date.parse(j.lockedUntil) < Date.now() ? " · 租约过期，等待恢复" : ""}</p>{j.error && <p className="error">{j.error}</p>}</article>) : <p className="muted">暂无剩余任务。</p>}</details>
  </section>;
}
