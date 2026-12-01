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
  const ep = await db.episode.findUnique({
    where: { id },
    include: { season: true },
  });
  if (!ep) notFound();
  const [mine, comments, siblings] = await Promise.all([
    u
      ? db.progress.findUnique({
          where: { userId_episodeId: { userId: u.id, episodeId: id } },
        })
      : Promise.resolve(null),
    db.progress.findMany({
      where: {
        episodeId: id,
        comment: { not: "" },
        user: {
          ...publicEvaluationUser,
          collections: { some: { seasonId: ep.seasonId, private: false } },
        },
      },
      include: { user: { select: { username: true, id: true } } },
      orderBy: { updatedAt: "asc" },
      take: 100,
    }),
    db.episode.findMany({
      where: {
        seasonId: ep.seasonId,
        number: { in: [ep.number - 1, ep.number + 1] },
      },
      orderBy: { number: "asc" },
    }),
  ]);
  return (
    <>
      <p className="breadcrumb">
        <Link href={`/subject/${ep.seasonId}/episodes`}>
          {ep.season.title} / 章节
        </Link>
      </p>
      <div className="page-heading">
        <h1>
          ep.{ep.number} {ep.title || `第 ${ep.number} 集`}
        </h1>
      </div>
      <div className="two-columns">
        <main>
          <Section title="单集吐槽">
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
              <Form command="episode.comment">
                <Hidden name="episodeId" value={id} />
                <label>
                  看完这一集的感受
                  <textarea
                    name="comment"
                    maxLength={2000}
                    rows={5}
                    defaultValue={mine?.comment}
                    placeholder="说点什么吧…"
                  />
                </label>
                <p className="muted">
                  吐槽随这季的收藏及账户评价隐私设置展示；清空并保存即可删除。
                </p>
                <button className="primary">保存吐槽</button>
              </Form>
            </Section>
          ) : (
            <Link href="/account">登录后写吐槽 →</Link>
          )}
          <div className="pagination">
            {siblings.map((e) => (
              <Link href={`/ep/${e.id}`} key={e.id}>
                {e.number < ep.number ? "← 上一集" : "下一集 →"}
              </Link>
            ))}
          </div>
        </main>
        <aside>
          <Section title="收视进度">
            {u ? (
              <>
                <p>{mine?.watched ? "这集已经看过了" : "这集还没有看过"}</p>
                <Form command="progress">
                  <Hidden name="episodeId" value={id} />
                  <Hidden name="watched" value={!mine?.watched} />
                  <button className="primary">
                    {mine?.watched ? "撤销看过" : "标记看过"}
                  </button>
                </Form>
                <Form command="progress.until">
                  <Hidden name="episodeId" value={id} />
                  <button>标记看到这里</button>
                </Form>
              </>
            ) : (
              <Link href="/account">登录后记录进度 →</Link>
            )}
          </Section>
          <Link href={`/subject/${ep.seasonId}`}>返回短剧条目 →</Link>
        </aside>
      </div>
    </>
  );
}
