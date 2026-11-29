import Link from "next/link";
import type { Novel, NovelCollection } from "@prisma/client";
import { Form, Hidden } from "./form";
import { Cover } from "./ui";
import { readingStatuses } from "@/lib/fanqie-rules";

export function NovelRow({
  novel,
  children,
}: {
  novel: Pick<Novel, "id" | "title" | "author" | "cover">;
  children?: React.ReactNode;
}) {
  return (
    <article className="season-row">
      <Link href={`/novel/${novel.id}`}>
        <Cover season={novel} small />
      </Link>
      <div className="row-body">
        <h3>
          <Link href={`/novel/${novel.id}`}>{novel.title}</Link>
        </h3>
        <p className="muted">{novel.author || "作者暂无"} · 小说</p>
        {children}
      </div>
    </article>
  );
}
export function NovelCollectionEditor({
  novelId,
  collection,
}: {
  novelId: string;
  collection: NovelCollection | null;
}) {
  return (
    <details className="collection-editor">
      <summary className="button primary">
        {collection ? "修改阅读收藏" : "收藏这本小说"}
      </summary>
      <div className="collection-popup">
        <Form command="novel.collection">
          <Hidden name="novelId" value={novelId} />
          <label>
            阅读状态
            <select name="status" defaultValue={collection?.status || "WISH"}>
              {Object.entries(readingStatuses).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            我的评分
            <select name="rating" defaultValue={collection?.rating || ""}>
              <option value="">暂不评分</option>
              {Array.from({ length: 10 }, (_, i) => 10 - i).map((n) => (
                <option key={n} value={n}>
                  {n} 分
                </option>
              ))}
            </select>
          </label>
          <label>
            短评
            <textarea
              name="comment"
              maxLength={2000}
              rows={4}
              defaultValue={collection?.comment}
            />
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              name="private"
              defaultChecked={collection?.private}
            />
            私密收藏
          </label>
          <button className="primary">保存小说收藏</button>
        </Form>
        {collection ? (
          <Form
            command="novel.collection.remove"
            confirm="移除收藏将一并删除个人章节进度和评价，确定吗？"
          >
            <Hidden name="novelId" value={novelId} />
            <button className="danger">移除收藏及记录</button>
          </Form>
        ) : null}
      </div>
    </details>
  );
}
