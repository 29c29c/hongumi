import { displayCoverUrl } from "@/lib/cover-archive";
import Link from "next/link";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { Empty, ProgressGrid, SeasonRow, Section } from "@/components/ui";
export default async function Home() {
  const user = await currentUser();
  const [collections, recent] = await Promise.all([
    user
      ? db.collection.findMany({
          where: { userId: user.id, status: "DOING" },
          include: {
            season: {
              include: {
                episodes: {
                  orderBy: { number: "asc" },
                  include: { progress: { where: { userId: user.id } } },
                },
              },
            },
          },
          orderBy: { updatedAt: "desc" },
          take: 30,
        })
      : Promise.resolve([]),
    db.season.findMany({ orderBy: { createdAt: "desc" }, take: 6 }),
  ]);
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>
            {user ? `${user.username}，今天看到哪里了？` : "红果追剧计划"}
          </h1>
          <p className="muted">把看过的故事，留在这里。</p>
        </div>
        <Link className="button" href="/search">
          寻找下一部短剧
        </Link>
      </div>
      <div className="two-columns">
        <main>
          <Section
            title="我的收视进度"
            aside={
              <Link href={user ? `/user/${user.username}` : "/account"}>
                全部收藏 →
              </Link>
            }
          >
            {collections.length ? (
              collections.map((c) => (
                <SeasonRow
                  key={c.id}
                  season={c.season}
                  meta={
                    <p className="progress-caption">
                      已看{" "}
                      {
                        c.season.episodes.filter((e) => e.progress[0]?.watched)
                          .length
                      }{" "}
                      / {c.season.episodeCount} 集
                    </p>
                  }
                >
                  <ProgressGrid
                    episodes={c.season.episodes}
                    progress={c.season.episodes.flatMap((e) => e.progress)}
                    interactive
                  />
                </SeasonRow>
              ))
            ) : (
              <Empty>
                {user ? (
                  <>
                    <Link href="/search">搜索喜欢的短剧</Link>
                    ，标记“在看”，就可以在这里点格子了。
                  </>
                ) : (
                  <>
                    <Link href="/account">登录</Link>后，开始记录你的追剧进度。
                  </>
                )}
              </Empty>
            )}
          </Section>
          <Section
            title="最近收录"
            aside={<Link href="/search">搜索红果 →</Link>}
          >
            {recent.length ? (
              <div className="poster-shelf">
                {recent.map(async (s) => (
                  <Link
                    key={s.id}
                    href={`/subject/${s.id}`}
                    className="poster-item"
                  >
                    {s.cover ? (
                      <img
                        src={await displayCoverUrl(s.cover)}
                        alt={`${s.title}封面`}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <span className="poster-placeholder">暂无封面</span>
                    )}
                    <strong>{s.title}</strong>
                    <span>{s.episodeCount} 集</span>
                  </Link>
                ))}
              </div>
            ) : (
              <Empty>还没有收录的短剧，搜索后即可添加。</Empty>
            )}
          </Section>
        </main>
        <aside>
          <div className="side-note">
            <h2>你的短剧备忘录</h2>
            <p>
              想看、在看、看过。
              <br />
              给故事一个位置，也给自己的感受留一点空间。
            </p>
            <p>收藏季条目后，可以逐集记录进度，写下吐槽和长评。</p>
          </div>
          <Section title="等待下一个故事">
            <p className="muted">
              在系列页订阅新季度，发现续作后通过站内通知和邮件提醒你。
            </p>
            {user ? (
              <Link href="/notifications">查看我的通知 →</Link>
            ) : (
              <Link href="/account?mode=register">使用邀请码注册 →</Link>
            )}
          </Section>
        </aside>
      </div>
    </>
  );
}
