import { AsyncLocalStorage } from "node:async_hooks";
import { db } from "./db";
export class QuarterPausedError extends Error {
  constructor() { super("后台季度任务已暂停，保留进度等待继续"); }
}
type Context = { queue: "catalog" | "subscription"; id: string; token: string };
const context = new AsyncLocalStorage<Context>();
export const quarterKinds = ["season-sync", "season-discovery"];
export async function quarterControl() {
  return (await db.quarterControl.findUnique({ where: { id: "global" } })) ?? { paused: true, heartbeatAt: null };
}
export async function setQuarterPaused(paused: boolean) {
  await db.quarterControl.upsert({ where: { id: "global" }, create: { id: "global", paused }, update: { paused } });
  return { message: paused ? "已请求暂停：已发出的请求结束后停止，任务保留，不消耗重试次数。" : "已继续后台季度任务；worker 将处理待办队列。" };
}
export async function quarterHeartbeat() {
  await db.quarterControl.upsert({ where: { id: "global" }, create: { id: "global", heartbeatAt: new Date() }, update: { heartbeatAt: new Date() } });
}
async function touch(c: Context, phase?: string) {
  const data = { lockedUntil: new Date(Date.now() + 180000), ...(phase ? { phase } : {}) };
  const result = c.queue === "catalog"
    ? await db.catalogJob.updateMany({ where: { id: c.id, status: c.token }, data })
    : await db.jobRun.updateMany({ where: { key: c.id, status: c.token }, data });
  if (!result.count) throw new QuarterPausedError();
}
// Manual searches/imports have no context and deliberately bypass the background switch.
export async function quarterRequestCheckpoint(phase?: string) {
  const c = context.getStore();
  if (!c) return;
  if ((await quarterControl()).paused) throw new QuarterPausedError();
  await touch(c, phase);
}
export async function withQuarterTask<T>(c: Context, run: () => Promise<T>) {
  return context.run(c, async () => {
    await quarterRequestCheckpoint("准备执行");
    const heartbeat = setInterval(() => { void Promise.all([touch(c), quarterHeartbeat()]).catch(() => {}); }, 30000);
    heartbeat.unref();
    try { return await run(); } finally { clearInterval(heartbeat); }
  });
}
export async function quarterTaskState() {
  const [control, catalog, subscriptions, missing] = await Promise.all([
    quarterControl(),
    db.catalogJob.findMany({ where: { kind: { in: quarterKinds } }, orderBy: { createdAt: "asc" } }),
    db.jobRun.findMany({ where: { OR: [{ key: { startsWith: "seasons:" } }, { key: { startsWith: "auto-baseline:" } }] }, orderBy: { startedAt: "asc" } }),
    db.$queryRaw<{ count: bigint }[]>`SELECT COUNT(DISTINCT s."sourceId") AS count FROM "HongguoImportItem" i JOIN "HongguoJob" b ON b.id=i."jobId" AND b.kind='IMPORT' JOIN "Season" s ON s.id=i."seasonId" AND s."sourceId"=i."sourceId" WHERE i.status IN ('DONE','EXISTS') AND NOT EXISTS (SELECT 1 FROM "CatalogJob" j WHERE j.key='season-sync:' || s."sourceId" || '::manual') AND NOT EXISTS (SELECT 1 FROM "CatalogBlock" c WHERE c.kind='season' AND c."sourceId"=s."sourceId")`,
  ]);
  const now = Date.now();
  function state(status: string, availableAt: Date, attempts: number, finished?: Date | null, error?: string | null, lockedUntil?: Date | null) {
    if (status.startsWith("RUNNING:") && lockedUntil && lockedUntil.getTime() > now) return "running";
    if (finished) return error && attempts >= 3 ? "failed" : "done";
    if (status === "DONE") return "done";
    if (status === "FAILED") return "failed";
    return availableAt.getTime() > now ? "retry" : "pending";
  }
  const rows = [
    ...catalog.map(j => ({ id: j.id, sourceId: j.sourceId, seriesId: "", kind: j.kind, state: state(j.status, j.availableAt, j.attempts, undefined, undefined, j.lockedUntil), phase: j.phase, error: j.error, nextAt: j.availableAt.toISOString(), lockedUntil: j.lockedUntil?.toISOString() })),
    ...subscriptions.map(j => ({ id: j.key, sourceId: "", seriesId: j.key.split(":").at(-1)!, kind: j.key.startsWith("seasons:") ? "subscription" : "baseline", state: state(j.status, j.availableAt, j.attempts, j.finishedAt, j.error, j.lockedUntil), phase: j.phase, error: j.error, nextAt: j.availableAt.toISOString(), lockedUntil: j.lockedUntil?.toISOString() })),
  ];
  const [seasons, series] = await Promise.all([
    db.season.findMany({ where: { sourceId: { in: [...new Set(rows.map(r => r.sourceId).filter(Boolean))] } }, select: { sourceId: true, title: true } }),
    db.series.findMany({ where: { id: { in: [...new Set(rows.map(r => r.seriesId).filter(Boolean))] } }, select: { id: true, title: true } }),
  ]);
  const titles = new Map([...seasons.map(s => [s.sourceId, s.title] as const), ...series.map(s => [s.id, s.title] as const)]);
  const running = rows.filter(r => r.state === "running").length;
  const heartbeatAt = control.heartbeatAt?.toISOString() ?? null;
  const workerAlive = !!heartbeatAt && now - Date.parse(heartbeatAt) < 90000;
  return { paused: control.paused, heartbeatAt, workerAlive, status: !workerAlive ? "worker 无心跳" : control.paused ? (running ? "暂停中" : "已暂停") : "运行中", unscheduled: Number(missing[0]?.count || 0),
    groups: ["season-sync", "season-discovery", "subscription", "baseline"].map(kind => { const list = rows.filter(r => r.kind === kind); return { kind, total: list.length, ...Object.fromEntries(["pending", "running", "retry", "done", "failed"].map(s => [s, list.filter(r => r.state === s).length])) }; }),
    items: rows.filter(r => r.state !== "done").sort((a, b) => Number(b.state === "running") - Number(a.state === "running")).slice(0, 50).map(r => ({ ...r, title: titles.get(r.sourceId || r.seriesId) || r.sourceId || r.seriesId })),
  };
}
