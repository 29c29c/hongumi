import Link from "next/link";
import { Form } from "./form";
export default function ProfileHeader({
  owner,
  isOwner,
  active = "season",
}: {
  owner: { username: string; createdAt: Date; bio: string };
  isOwner: boolean;
  active?: "season" | "novel" | "timeline";
}) {
  const root = `/user/${encodeURIComponent(owner.username)}`;
  const joined = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "long",
  }).format(owner.createdAt);
  return (
    <>
      <header className="profile-header">
        <div className="profile-avatar" aria-hidden="true">
          {Array.from(owner.username)[0]}
        </div>
        <div className="profile-identity">
          <h1>
            {owner.username}
            <span>的个人主页</span>
          </h1>
          <p>
            @{owner.username}
            <span>· {joined} 加入</span>
          </p>
        </div>
        {isOwner ? (
          <Link className="button profile-settings" href="/settings">
            账户设置
          </Link>
        ) : null}
      </header>
      <section className="profile-bio" aria-label="个人说明">
        <div className="profile-bio-heading">
          <h2>个人说明</h2>
          {isOwner ? (
            <details>
              <summary>编辑个人说明</summary>
              <Form command="profile.bio">
                <label>
                  自我介绍
                  <textarea
                    aria-label="自我介绍"
                    name="bio"
                    rows={6}
                    maxLength={5000}
                    defaultValue={owner.bio}
                  />
                </label>
                <button className="primary">保存个人说明</button>
              </Form>
            </details>
          ) : null}
        </div>
        <p className={owner.bio ? "prose" : "muted"}>
          {owner.bio || "还没有填写个人说明。"}
        </p>
      </section>
      <nav className="tabs" aria-label="个人主页导航">
        <Link className={active === "season" ? "active" : ""} href={root}>
          短剧收藏
        </Link>
        <Link
          className={active === "novel" ? "active" : ""}
          href={`${root}?type=novel`}
        >
          小说收藏
        </Link>
        <Link
          className={active === "timeline" ? "active" : ""}
          href={`${root}/timeline`}
        >
          时间胶囊
        </Link>
      </nav>
    </>
  );
}
