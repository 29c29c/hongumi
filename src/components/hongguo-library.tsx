"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import QuickCollection from "./quick-collection";
import type { WatchStatus } from "@prisma/client";
import type { FormState } from "@/app/actions";
const labels: Record<string, string> = {
  favorite: "收藏",
  reservation: "预约",
  like: "爱心",
};
const states: Record<string, string> = {
  PENDING: "等待处理",
  RUNNING: "同步中",
  DONE: "已完成",
  PARTIAL: "部分完成",
  FAILED: "失败",
  PAUSED: "已暂停",
  EXISTS: "已收录",
  UNAVAILABLE: "已下架，无法收录",
  CREATING: "正在申请二维码",
  WAITING: "等待扫码",
  SCANNED: "已扫码，请在手机确认",
  BOUND: "绑定成功",
  CANCELLED: "已取消",
  EXPIRED: "已过期",
  VERIFYING: "正在核对账号",
};
type Job = {
  id: string;
  kind: string;
  category: string;
  status: string;
  error: string | null;
  items: {
    id: string;
    sourceId: string;
    title: string;
    status: string;
    seasonId: string | null;
    error: string | null;
  }[];
};
type Account = {
  enabled: boolean;
  binding: { id: string; name: string; status: string } | null;
  jobs: Job[];
  sync?: {
    category: string;
    status?: string;
    lastSuccessAt: string | null;
    error?: string | null;
    unresolved?: number;
  }[];
};
type Row = {
  id: string;
  sourceId: string;
  title: string;
  summary: string;
  cover: string;
  episodeCount: number;
  online: boolean;
  unavailable: boolean;
  categories: string[];
  seasonId: string | null;
  status?: WatchStatus;
  private: boolean;
  blocked: boolean;
};
function canImport(row: Row) {
  return !row.seasonId && row.online && !row.unavailable && !row.blocked;
}
type Library = {
  rows: Row[];
  page: number;
  pages: number;
  total: number;
  sourceOrderReady?: boolean;
};
type Qr = {
  id: string;
  status: string;
  image: string;
  error: string | null;
  expiresAt: string;
};
async function api<T>(path: string, data?: unknown): Promise<T> {
  const res = await fetch(
    `/api/hongguo/${path}`,
    data === undefined
      ? { cache: "no-store" }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        },
  );
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || "请求失败");
  return result;
}
export default function HongguoLibrary({ enabled }: { enabled: boolean }) {
  const [account, setAccount] = useState<Account | null>(null),
    [library, setLibrary] = useState<Library>({
      rows: [],
      total: 0,
      page: 1,
      pages: 1,
    });
  const [catalogued, setCatalogued] = useState("yes"),
    [category, setCategory] = useState("all"),
    [collected, setCollected] = useState("all"),
    [order, setOrder] = useState("asc"),
    [q, setQ] = useState(""),
    [search, setSearch] = useState(""),
    [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Map<string, string>>(new Map()),
    [operation, setOperation] = useState<string | null>(null),
    [qr, setQr] = useState<Qr | null>(null);
  const [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true);
  const generation = useRef(0),
    binding = useRef<string | null>(null),
    qrBound = useRef(false);
  const refreshAccount = useCallback(async () => {
    const result = await api<Account>("account");
    setAccount(result);
    return result;
  }, []);
  const refreshLibrary = useCallback(async () => {
    const version = ++generation.current;
    const params = new URLSearchParams({
      catalogued,
      category,
      collected: catalogued === "yes" ? collected : "all",
      order: catalogued === "no" ? order : "asc",
      q: search,
      page: String(page),
    });
    const result = await api<Library>(`library?${params}`);
    if (version === generation.current) {
      setLibrary(result);
      setLoading(false);
    }
  }, [catalogued, category, collected, order, search, page]);
  // A sync tab can stay open across deployments. Post to the stable JSON
  // endpoint, then refresh the current filters without a full layout refresh.
  const currentLibrary = useRef(refreshLibrary);
  useEffect(() => {
    currentLibrary.current = refreshLibrary;
  }, [refreshLibrary]);
  async function saveStatus(_previous: FormState, data: FormData): Promise<FormState> {
    try {
      const response = await fetch("/api/collection/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seasonId: data.get("seasonId"), status: data.get("status") }),
      });
      const result = await response.json();
      if (!response.ok || !result.message)
        return { error: result.error || "收藏未能保存，请重试" };
    } catch {
      return { error: "未能确认收藏结果，请刷新片单后重试" };
    }
    try {
      await currentLibrary.current();
    } catch {
      return { error: "收藏已保存，片单刷新失败，请重新加载" };
    }
    return { message: "收藏状态已保存" };
  }
  useEffect(() => {
    let alive = true;
    refreshAccount().catch((e) => {
      if (alive) setError(e.message);
    });
    return () => {
      alive = false;
    };
  }, [refreshAccount]);
  useEffect(() => {
    setLoading(true);
    refreshLibrary().catch((e) => {
      setLoading(false);
      setError(e.message);
    });
    return () => {
      generation.current++;
    };
  }, [refreshLibrary]);
  useEffect(() => {
    if (!account) return;
    const id = account.binding?.id || null;
    if (binding.current !== id) {
      binding.current = id;
      setSelected(new Map());
      void refreshLibrary().catch((e) => setError(e.message));
    }
  }, [account, refreshLibrary]);
  const running = account?.jobs.some((j) =>
    ["PENDING", "RUNNING"].includes(j.status),
  );
  useEffect(() => {
    if (!running) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (stopped) return;
      try {
        if (document.visibilityState === "visible") {
          await refreshAccount();
          await refreshLibrary();
        }
      } catch (e) {
        if (!stopped) setError(e instanceof Error ? e.message : "读取状态失败");
      }
      if (!stopped) timer = setTimeout(poll, 3000);
    };
    timer = setTimeout(poll, 3000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [running, refreshAccount, refreshLibrary]);
  useEffect(() => {
    if (!operation) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (stopped) return;
      try {
        const result = await api<Qr>(`qr/${operation}`);
        if (stopped) return;
        setQr(result);
        if (result.status === "BOUND") {
          qrBound.current = true;
          setOperation(null);
          setQr(null);
          setMessage("红果账号绑定成功，已开始首次同步");
          await refreshAccount();
          await refreshLibrary();
          return;
        }
        if (["FAILED", "EXPIRED", "CANCELLED"].includes(result.status)) {
          setOperation(null);
          return;
        }
      } catch (e) {
        if (!stopped)
          setError(e instanceof Error ? e.message : "读取扫码状态失败");
      }
      if (!stopped) timer = setTimeout(poll, 3000);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [operation, refreshAccount, refreshLibrary]);
  useEffect(() => {
    if (!operation) return;
    const cancel = () => {
      if (!qrBound.current)
        void fetch("/api/hongguo/qr/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: operation }),
          keepalive: true,
        });
    };
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, [operation]);
  async function act(task: () => Promise<{ message?: string }>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await task();
      if (result.message) setMessage(result.message);
      await refreshAccount();
      await refreshLibrary();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  function filter(
    next: string,
    kind: "catalogued" | "category" | "collected" | "order",
  ) {
    setSelected(new Map());
    setPage(1);
    if (kind === "catalogued") setCatalogued(next);
    else if (kind === "category") setCategory(next);
    else if (kind === "collected") setCollected(next);
    else setOrder(next);
  }
  const choose = (row: Row, checked: boolean) =>
    setSelected((previous) => {
      const next = new Map(previous);
      if (checked) {
        if (next.size < 50) next.set(row.id, row.title);
      } else next.delete(row.id);
      return next;
    });
  const selectable = library.rows.filter(canImport);
  const togglePage = () =>
    setSelected((previous) => {
      const next = new Map(previous),
        all = selectable.every((r) => next.has(r.id));
      for (const r of selectable) {
        if (all) next.delete(r.id);
        else if (next.size < 50) next.set(r.id, r.title);
      }
      return next;
    });
  return (
    <div className="hongguo-library">
      <section className="section hg-account" aria-label="红果账号绑定">
        <h2>红果账号</h2>
        {!enabled ? (
          <p className="muted">
            此功能尚未启用。管理员配置账号加密密钥并启用功能后，可在这里扫码绑定。
          </p>
        ) : null}
        <p>
          {account?.binding
            ? `${account.binding.name} · ${account.binding.status === "ACTIVE" ? "已绑定" : "授权已暂停，请重新扫码"}`
            : account
              ? "尚未绑定红果账号"
              : "正在读取绑定状态…"}
        </p>
        <div className="hg-tools">
          <button
            disabled={!enabled || busy}
            onClick={() =>
              void act(async () => {
                if (
                  account?.binding &&
                  !confirm(
                    "重新扫码确认后会清除旧账号的同步片单；本站条目和个人收藏保留。继续？",
                  )
                )
                  return {};
                qrBound.current = false;
                const r = await api<{ operationId: string }>("qr/start", {});
                setOperation(r.operationId);
                setQr(null);
                return { message: "请使用红果 App 的扫一扫，扫描下方二维码" };
              })
            }
          >
            {account?.binding ? "重新扫码 / 换绑" : "扫码绑定红果"}
          </button>
          {account?.binding ? (
            <>
              <button
                disabled={
                  !enabled ||
                  busy ||
                  running ||
                  account.binding.status !== "ACTIVE"
                }
                onClick={() => void act(() => api("sync", {}))}
              >
                同步片单
              </button>
              <button
                disabled={busy}
                className="danger"
                onClick={() => {
                  if (
                    confirm(
                      "解绑将删除红果授权和同步片单，保留本站公共条目和个人收藏。确定解绑？",
                    )
                  )
                    void act(() => api("unbind", {}));
                }}
              >
                解绑
              </button>
            </>
          ) : null}
        </div>
        {operation || qr ? (
          <div className="hg-qr" role="status">
            <p>{states[qr?.status || "CREATING"] || qr?.status}</p>
            {operation && qr?.image ? (
              <img
                src={qr.image}
                width={200}
                height={200}
                alt="使用红果 App 扫描此登录二维码"
              />
            ) : null}
            <p className="muted">
              红果 App → 我的 → 菜单 → 工具 →
              扫一扫，并在手机确认。二维码过期后请重新申请。
            </p>
            {qr?.error ? <p className="error">{qr.error}</p> : null}
            <button
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const id = operation;
                  setOperation(null);
                  setQr(null);
                  return id ? api("qr/cancel", { id }) : {};
                })
              }
            >
              关闭扫码
            </button>
          </div>
        ) : null}
        {account?.sync ? (
          <div className="hg-sync-grid">
            {account.sync.map((s) => (
              <div key={s.category}>
                <strong>{labels[s.category]}</strong>
                <span>{states[s.status || ""] || "尚未同步"}</span>
                <small>
                  完整同步：
                  {s.lastSuccessAt
                    ? new Date(s.lastSuccessAt).toLocaleString("zh-CN", {
                        timeZone: "Asia/Shanghai",
                      })
                    : "尚无完整快照"}
                </small>
                {s.error ? <small className="error">{s.error}</small> : null}
                {s.unresolved ? (
                  <small>有 {s.unresolved} 条记录无法明确映射到短剧</small>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        <p className="muted">
          首次绑定自动同步，之后仅点击“同步片单”更新。筛选和翻页读取本站数据库，不修改红果账号片单。
        </p>
      </section>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
      <nav className="tabs" aria-label="本站收录状态">
        {[
          ["yes", "本站已收录"],
          ["no", "待收录"],
          ["unavailable", "已下架"],
        ].map(([key, label]) => (
          <button
            key={key}
            className={catalogued === key ? "active" : ""}
            aria-pressed={catalogued === key}
            onClick={() => filter(key, "catalogued")}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="hg-tools" aria-label="片单分类">
        {[["all", "全部"], ...Object.entries(labels)].map(([key, label]) => (
          <button
            key={key}
            aria-pressed={category === key}
            className={category === key ? "primary" : ""}
            onClick={() => filter(key, "category")}
          >
            {label}
          </button>
        ))}
      </div>
      {catalogued === "no" ? (
        <div className="hg-tools" aria-label="红果片单排序">
          <span>排序：</span>
          {[
            ["asc", "正序"],
            ["desc", "倒序"],
          ].map(([key, label]) => (
            <button
              key={key}
              aria-pressed={order === key}
              className={order === key ? "primary" : ""}
              onClick={() => filter(key, "order")}
            >
              {label}
            </button>
          ))}
          <span className="muted">
            正序保留红果顺序；倒序将整个筛选结果反向排列后再分页。
          </span>
        </div>
      ) : null}
      {catalogued === "no" ? (
        <p className="muted">
          {library.sourceOrderReady === false
            ? "点击“同步片单”后，即可按红果片单顺序排列。"
            : order === "desc"
              ? category === "all"
                ? "按正序合并去重后的完整列表倒序排列，从原列表末尾开始展示。"
                : "按最近一次完整同步的红果片单顺序反向排列。"
              : category === "all"
                ? "按收藏、爱心、预约合并去重，各分类保留最近一次完整同步的红果顺序。"
                : "按最近一次完整同步的红果片单顺序排列。"}
        </p>
      ) : null}
      {catalogued === "yes" ? (
        <div className="hg-tools" aria-label="本站收藏状态">
          <span>本站是否已收藏：</span>
          {[
            ["all", "全部"],
            ["yes", "已收藏"],
            ["no", "未收藏"],
          ].map(([key, label]) => (
            <button
              key={key}
              aria-pressed={collected === key}
              className={collected === key ? "primary" : ""}
              onClick={() => filter(key, "collected")}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      <form
        className="search-bar"
        onSubmit={(e) => {
          e.preventDefault();
          setSelected(new Map());
          setPage(1);
          setSearch(q);
        }}
      >
        <input
          aria-label="搜索红果片单"
          value={q}
          maxLength={120}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索已同步的片单…"
        />
        <button>搜索</button>
      </form>
      {catalogued === "no" ? (
        <div className="hg-tools">
          <button disabled={loading || !selectable.length || busy} onClick={togglePage}>
            全选 / 取消本页
          </button>
          <span>已选 {selected.size} / 50 部</span>
          <button
            className="primary"
            disabled={!selected.size || busy}
            onClick={() =>
              void act(async () => {
                const r = await api<{ message: string }>("import", {
                  memberIds: [...selected.keys()],
                });
                setSelected(new Map());
                return r;
              })
            }
          >
            批量收录到网站
          </button>
          {selected.size ? (
            <button onClick={() => setSelected(new Map())}>清空选择</button>
          ) : null}
        </div>
      ) : null}
      <p className="muted">
        共 {library.total} 部；同一作品的多个来源会合并展示。
        {catalogued === "unavailable"
          ? "保留确认下架时的片单资料，后续同步和批量收录会跳过这些作品。"
          : catalogued === "no"
            ? "收录不会自动加入本站个人收藏。"
            : "可直接设置本站收藏状态，或进入条目页。"}
      </p>
      <div aria-busy={loading}>
        {loading ? (
          <p className="muted">正在读取片单…</p>
        ) : !library.rows.length ? (
          <p className="muted">
            {account?.binding
              ? catalogued === "unavailable"
                ? "当前筛选没有已下架作品。"
                : "当前筛选没有已同步作品，请查看上方各分类同步状态。"
              : "绑定并同步后，片单将显示在这里。"}
          </p>
        ) : (
          library.rows.map((row) => (
            <article className="season-row hg-row" key={row.sourceId}>
              {catalogued === "no" ? (
                <input
                  type="checkbox"
                  aria-label={`选择收录 ${row.title}`}
                  checked={selected.has(row.id)}
                  disabled={
                    busy ||
                    !canImport(row) ||
                    (!selected.has(row.id) && selected.size >= 50)
                  }
                  onChange={(e) => choose(row, e.target.checked)}
                />
              ) : null}
              {row.cover ? (
                <img
                  className="hg-cover"
                  src={row.cover}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="hg-cover hg-placeholder" aria-hidden="true">
                  暂无封面
                </div>
              )}
              <div className="row-body">
                <h3>
                  {row.seasonId ? (
                    <Link href={`/subject/${row.seasonId}`}>{row.title}</Link>
                  ) : (
                    row.title
                  )}
                </h3>
                <div className="hg-badges">
                  {row.categories.map((c) => (
                    <span key={c}>{labels[c]}</span>
                  ))}
                  <span>
                    {row.unavailable
                      ? "已下架"
                      : row.online
                        ? row.episodeCount
                          ? `${row.episodeCount} 集`
                          : "已上线"
                        : "待上线"}
                  </span>
                </div>
                <p>{row.summary || "简介暂无"}</p>
                {row.seasonId ? (
                  <div className="hg-tools">
                    <QuickCollection
                      type="season"
                      id={row.seasonId}
                      title={row.title}
                      status={row.status}
                      isPrivate={row.private}
                      saveAction={saveStatus}
                    />
                    <Link href={`/subject/${row.seasonId}`}>查看条目 →</Link>
                  </div>
                ) : row.blocked ? (
                  <p className="error">管理员已屏蔽，仅管理员可恢复收录。</p>
                ) : !row.online ? (
                  <p className="muted">
                    待上线，暂不可收录；下次同步后更新状态。
                  </p>
                ) : null}
              </div>
            </article>
          ))
        )}
      </div>
      <nav className="pagination hg-pagination" aria-label="红果片单分页">
        <button
          disabled={library.page <= 1 || loading}
          onClick={() => setPage(library.page - 1)}
        >
          上一页
        </button>
        <span>
          第 {library.page} / {library.pages} 页
        </span>
        <button
          disabled={library.page >= library.pages || loading}
          onClick={() => setPage(library.page + 1)}
        >
          下一页
        </button>
        <form
          className="hg-page-jump"
          key={`${catalogued}:${category}:${collected}:${order}:${search}:${library.page}:${library.pages}`}
          onSubmit={(event) => {
            event.preventDefault();
            const target = Number(
              new FormData(event.currentTarget).get("page"),
            );
            if (
              Number.isInteger(target) &&
              target >= 1 &&
              target <= library.pages
            )
              setPage(target);
          }}
        >
          <label>
            跳至
            <input
              name="page"
              aria-label="跳转页码"
              type="number"
              min={1}
              max={library.pages}
              step={1}
              required
              defaultValue={library.page}
              disabled={loading}
            />
            页
          </label>
          <button disabled={loading}>跳转</button>
        </form>
      </nav>
      {account?.jobs.some((j) => j.kind === "IMPORT") ? (
        <section className="section">
          <h2>最近批量收录</h2>
          {account.jobs
            .filter((j) => j.kind === "IMPORT")
            .slice(0, 5)
            .map((j) => (
              <details
                key={j.id}
                open={["PENDING", "RUNNING"].includes(j.status)}
              >
                <summary>
                  {states[j.status]} · {j.items.length} 部
                </summary>
                {j.error ? <p className="error">{j.error}</p> : null}
                {j.items.map((i) => (
                  <p key={i.id}>
                    {i.title} · {states[i.status]}{" "}
                    {i.status === "PENDING" && i.error ? (
                      <span className="muted">
                        {["PENDING", "RUNNING"].includes(j.status)
                          ? i.error
                          : "自动重试已停止，可随本批次手动重试"}
                      </span>
                    ) : i.error && i.status !== "UNAVAILABLE" ? (
                      <span className="error">{i.error}</span>
                    ) : null}{" "}
                    {i.seasonId ? (
                      <Link href={`/subject/${i.seasonId}`}>查看条目</Link>
                    ) : null}
                  </p>
                ))}
                {!["PENDING", "RUNNING"].includes(j.status) &&
                j.items.some((i) =>
                  ["FAILED", "PENDING"].includes(i.status),
                ) ? (
                  <button
                    disabled={busy || !enabled}
                    onClick={() =>
                      void act(() => api("import/retry", { jobId: j.id }))
                    }
                  >
                    重试未成功项目
                  </button>
                ) : null}
              </details>
            ))}
        </section>
      ) : null}
    </div>
  );
}
