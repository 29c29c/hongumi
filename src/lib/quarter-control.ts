import { AsyncLocalStorage } from "node:async_hooks";
import { db } from "./db";
import { Prisma } from "@prisma/client";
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
  const now = new Date();
  // Normalize both queues inside PostgreSQL. Only bounded detail rows cross
  // into the application; aggregates include all retained history.
  const tasks = Prisma.sql`WITH raw AS (
    SELECT id, "sourceId", '' AS "seriesId", kind, status, "availableAt", attempts,
      NULL::timestamp AS "finishedAt", error, "lockedUntil", phase, "createdAt" AS "queuedAt"
    FROM "CatalogJob" WHERE kind IN ('season-sync', 'season-discovery')
    UNION ALL
    SELECT key, '', regexp_replace(key, '^.*:', ''),
      CASE WHEN key LIKE 'seasons:%' THEN 'subscription' ELSE 'baseline' END,
      status, "availableAt", attempts, "finishedAt", error, "lockedUntil", phase, "startedAt"
    FROM "JobRun" WHERE key LIKE 'seasons:%' OR key LIKE 'auto-baseline:%'
  ), tasks AS (
    SELECT *, CASE
      WHEN status LIKE 'RUNNING:%' AND "lockedUntil" > ${now} THEN 'running'
      WHEN "finishedAt" IS NOT NULL THEN CASE WHEN error IS NOT NULL AND error <> '' AND attempts >= 3 THEN 'failed' ELSE 'done' END
      WHEN status = 'DONE' THEN 'done' WHEN status = 'FAILED' THEN 'failed'
      WHEN "availableAt" > ${now} THEN 'retry' ELSE 'pending' END AS state
    FROM raw
  )`;
  type Task = { id: string; sourceId: string; seriesId: string; kind: string; state: string; phase: string; error: string | null; availableAt: Date; lockedUntil: Date | null };
  const [control, counts, details, missing] = await Promise.all([
    quarterControl(),
    db.$queryRaw<{ kind: string; state: string; count: bigint }[]>(Prisma.sql`${tasks} SELECT kind, state, COUNT(*) AS count FROM tasks GROUP BY kind, state`),
    db.$queryRaw<Task[]>(Prisma.sql`${tasks} SELECT * FROM tasks WHERE state <> 'done' ORDER BY (state = 'running') DESC, "queuedAt", id LIMIT 50`),
    db.$queryRaw<{ count: bigint }[]>`SELECT COUNT(DISTINCT s."sourceId") AS count FROM "HongguoImportItem" i JOIN "HongguoJob" b ON b.id=i."jobId" AND b.kind='IMPORT' JOIN "Season" s ON s.id=i."seasonId" AND s."sourceId"=i."sourceId" WHERE i.status IN ('DONE','EXISTS') AND NOT EXISTS (SELECT 1 FROM "CatalogJob" j WHERE j.key='season-sync:' || s."sourceId" || '::manual') AND NOT EXISTS (SELECT 1 FROM "CatalogBlock" c WHERE c.kind='season' AND c."sourceId"=s."sourceId")`,
  ]);
  const [seasons, series] = await Promise.all([
    db.season.findMany({ where: { sourceId: { in: [...new Set(details.map(r => r.sourceId).filter(Boolean))] } }, select: { sourceId: true, title: true } }),
    db.series.findMany({ where: { id: { in: [...new Set(details.map(r => r.seriesId).filter(Boolean))] } }, select: { id: true, title: true } }),
  ]);
  const titles = new Map([...seasons.map(s => [s.sourceId, s.title] as const), ...series.map(s => [s.id, s.title] as const)]);
  const running = counts.filter(r => r.state === "running").reduce((sum, r) => sum + Number(r.count), 0);
  const heartbeatAt = control.heartbeatAt?.toISOString() ?? null;
  const workerAlive = !!heartbeatAt && now.getTime() - Date.parse(heartbeatAt) < 90000;
  return { paused: control.paused, heartbeatAt, workerAlive, status: !workerAlive ? "worker 无心跳" : control.paused ? (running ? "暂停中" : "已暂停") : "运行中", unscheduled: Number(missing[0]?.count || 0),
    groups: ["season-sync", "season-discovery", "subscription", "baseline"].map(kind => {
      const list = counts.filter(r => r.kind === kind);
      const count = (state: string) => Number(list.find(r => r.state === state)?.count ?? 0);
      return { kind, total: list.reduce((sum, r) => sum + Number(r.count), 0),
        pending: count("pending"), running: count("running"), retry: count("retry"), done: count("done"), failed: count("failed") };
    }),
    items: details.map(r => ({ id: r.id, sourceId: r.sourceId, seriesId: r.seriesId, kind: r.kind, state: r.state, phase: r.phase, error: r.error,
      nextAt: r.availableAt.toISOString(), lockedUntil: r.lockedUntil?.toISOString(), title: titles.get(r.sourceId || r.seriesId) || r.sourceId || r.seriesId })),
  };
}
