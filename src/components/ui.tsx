import { displayCoverUrl } from "@/lib/cover-archive";
import Link from "next/link";
import { Form, Hidden } from "./form";
import type { Collection, Episode, Progress, Season } from "@prisma/client";
import { statuses } from "@/lib/rules";
export function Section({
  title,
  children,
  aside,
}: {
  title: string;
  children: React.ReactNode;
  aside?: React.ReactNode;
}) {
  return (
    <section className="section">
      <div className="section-heading">
        <h2>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}
export function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-mark" aria-hidden="true">
        ▦
      </span>
      <p>{children}</p>
    </div>
  );
}
export async function Cover({
  season,
  small = false,
}: {
  season: { title: string; cover: string };
  small?: boolean;
}) {
  return season.cover ? (
    <img
      className={small ? "cover small" : "cover"}
      src={await displayCoverUrl(season.cover)}
      alt={`${season.title}封面`}
      loading="lazy"
      referrerPolicy="no-referrer"
    />
  ) : (
    <div className={small ? "cover small cover-empty" : "cover cover-empty"}>
      暂无封面
    </div>
  );
}
export function ProgressGrid({
  episodes,
  progress,
  interactive = false,
}: {
  episodes: Episode[];
  progress: Progress[];
  interactive?: boolean;
}) {
  const map = new Map(progress.map((p) => [p.episodeId, p]));
  return (
    <div className="progress-grid">
      {episodes.map((e) => {
        const watched = map.get(e.id)?.watched === true;
        return (
          <div className="ep-cell" key={e.id}>
            {interactive ? (
              <Form command="progress" className="grid-form">
                <Hidden name="episodeId" value={e.id} />
                <Hidden name="watched" value={!watched} />
                <button
                  className={`ep-square ${watched ? "watched" : ""}`}
                  title={`第 ${e.number} 集：${watched ? "撤销看过" : "标记看过"}`}
                  aria-label={`第 ${e.number} 集：${watched ? "撤销看过" : "标记看过"}`}
                >
                  {e.number}
                </button>
              </Form>
            ) : (
              <Link
                className={`ep-square ${watched ? "watched" : ""}`}
                href={`/ep/${e.id}`}
                title={e.title || `第 ${e.number} 集`}
              >
                {e.number}
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}
export function CollectionEditor({
  seasonId,
  collection,
}: {
  seasonId: string;
  collection: Collection | null;
}) {
  return (
    <details className="collection-editor">
      <summary className="button primary">
        {collection ? "修改收藏" : "收藏这部短剧"}
      </summary>
      <div className="collection-popup">
        <Form command="collection">
          <Hidden name="seasonId" value={seasonId} />
          <label>
            收藏状态
            <select
              aria-label="收藏状态"
              name="status"
              defaultValue={collection?.status || "WISH"}
            >
              {Object.entries(statuses).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            我的评分
            <select
              aria-label="我的评分"
              name="rating"
              defaultValue={collection?.rating || ""}
            >
              <option value="">暂不评分</option>
              {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => (
                <option key={n} value={n}>
                  {n} 分 ·{" "}
                  {
                    [
                      "不忍直视",
                      "很差",
                      "差",
                      "较差",
                      "不过不失",
                      "还行",
                      "推荐",
                      "力荐",
                      "神作",
                      "超神作",
                    ][n - 1]
                  }
                </option>
              ))}
            </select>
          </label>
          <label>
            吐槽
            <textarea
              aria-label="吐槽"
              name="comment"
              maxLength={2000}
              rows={4}
              defaultValue={collection?.comment}
              placeholder="说说你的感受…"
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              name="private"
              defaultChecked={collection?.private}
            />
            仅自己可见（含进度和所有评价）
          </label>
          <button className="primary">保存收藏</button>
        </Form>
        {collection ? (
          <Form
            command="collection.remove"
            confirm="移除收藏会同时删除这季的个人进度和评价，确定继续？"
          >
            <Hidden name="seasonId" value={seasonId} />
            <button className="danger text-button">移除收藏及个人记录</button>
          </Form>
        ) : null}
      </div>
    </details>
  );
}
export function SeasonRow({
  season,
  meta,
  children,
}: {
  season: Season;
  meta?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <article className="season-row">
      <Link href={`/subject/${season.id}`}>
        <Cover season={season} small />
      </Link>
      <div className="row-body">
        <h3>
          <Link href={`/subject/${season.id}`}>{season.title}</Link>
        </h3>
        <p className="muted">
          {season.episodeCount || "暂无"} 集 /{" "}
          {season.sourceStatus || "状态暂无"}
        </p>
        {meta}
        {children}
      </div>
    </article>
  );
}
export function Time({ date }: { date: Date | null }) {
  return (
    <>
      {date
        ? new Intl.DateTimeFormat("zh-CN", {
            timeZone: "Asia/Shanghai",
            dateStyle: "medium",
            timeStyle: "short",
          }).format(date)
        : "尚未同步"}
    </>
  );
}
