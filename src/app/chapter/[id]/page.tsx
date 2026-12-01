import { publicEvaluationUser } from "@/lib/evaluation-privacy";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { Section, Time } from "@/components/ui";
import { Form, Hidden } from "@/components/form";
export default async function EpisodePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params,
    u = await currentUser();
  const ep = await db.novelChapter.findUnique({
    where: { id },
    include: { novel: true },
  });
  if (!ep) notFound();
  const [mine, comments, siblings] = await Promise.all([
    u
      ? db.novelProgress.findUnique({
          where: { userId_chapterId: { userId: u.id, chapterId: id } },
        })
      : Promise.resolve(null),
    db.novelProgress.findMany({
      where: {
        chapterId: id,
        comment: { not: "" },
        user: {
          ...publicEvaluationUser,
          novelCollections: { some: { novelId: ep.novelId, private: false } },
        },
      },
      include: { user: { select: { username: true, id: true } } },
      orderBy: { updatedAt: "asc" },
      take: 100,
    }),
    db.novelChapter.findMany({
      where: {
        novelId: ep.novelId,
        number: { in: [ep.number - 1, ep.number + 1] },
      },
      orderBy: { number: "asc" },
    }),
  ]);
  return (
    <>
      <p className="breadcrumb">
        <Link href={`/novel/${ep.novelId}/chapters`}>
          {ep.novel.title} / 章节
        </Link>
      </p>
      <div className="page-heading">
        <h1>
          ep.{ep.number} {ep.title || `第 ${ep.number} 章`}
        </h1>
      </div>
      <div className="two-columns">
        <main>
          <Section title="章节吐槽">
            {comments.length ? (
              comments.map((c) => (
                <article className="comment-row" key={c.id}>
                  <Link className="avatar" href={`/user/${c.user.username}`}>
                    {c.user.username.slice(0, 1)}
                  </Link>
                  <div>
                    <Link href={`/user/${c.user.username}`}>
                      {c.user.username}
                    </Link>
                    <p className="prose">{c.comment}</p>
                    <small className="muted">
                      <Time date={c.updatedAt} />
                    </small>
                  </div>
                </article>
              ))
            ) : (
              <p className="muted">还没有公开吐槽。</p>
            )}
          </Section>
          {u ? (
            <Section title="我的吐槽">
              <Form command="novel.chapter.comment">
                <Hidden name="chapterId" value={id} />
                <label>
                  读完这一章的感受
                  <textarea
                    name="comment"
                    maxLength={2000}
                    rows={5}
                    defaultValue={mine?.comment}
                    placeholder="说点什么吧…"
                  />
                </label>
                <p className="muted">
                  吐槽随整本小说的收藏及账户评价隐私设置展示；清空并保存即可删除。
                </p>
                <button className="primary">保存吐槽</button>
              </Form>
            </Section>
          ) : (
            <Link href="/account">登录后写吐槽 →</Link>
          )}
          <div className="pagination">
            {siblings.map((e) => (
              <Link href={`/chapter/${e.id}`} key={e.id}>
                {e.number < ep.number ? "← 上一章" : "下一章 →"}
              </Link>
            ))}
          </div>
        </main>
        <aside>
          <Section title="阅读进度">
            {u ? (
              <>
                <p>{mine?.read ? "这章已经读过了" : "这章还没有读过"}</p>
                <Form command="novel.progress">
                  <Hidden name="chapterId" value={id} />
                  <Hidden name="read" value={!mine?.read} />
                  <button className="primary">
                    {mine?.read ? "撤销已读" : "标记已读"}
                  </button>
                </Form>
                <Form command="novel.progress.until">
                  <Hidden name="chapterId" value={id} />
                  <button>标记读到这里</button>
                </Form>
              </>
            ) : (
              <Link href="/account">登录后记录进度 →</Link>
            )}
          </Section>
          <Link href={`/novel/${ep.novelId}`}>返回小说条目 →</Link>
        </aside>
      </div>
    </>
  );
}
