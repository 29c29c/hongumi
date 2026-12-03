import Link from "next/link";
import type { Metadata } from "next";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import "./globals.css";
export const metadata: Metadata = {
  title: { default: "Hongumi 红果追剧计划", template: "%s · Hongumi" },
  description: "记录看过的短剧，点亮每一集，等待下一个故事。",
};
export const dynamic = "force-dynamic";
export default async function Layout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await currentUser();
  const unread = user
    ? await db.notification.count({ where: { userId: user.id, readAt: null } })
    : 0;
  return (
    <html lang="zh-CN">
      <body>
        <header className="site-header">
          <div className="header-inner">
            <Link href="/" className="brand">
              <strong>
                Hongumi<span>红果追剧计划</span>
              </strong>
            </Link>
            <nav aria-label="主导航">
              <Link href="/">追剧</Link>
              <Link href="/search">发现短剧</Link>
              <Link href="/search?type=novel">小说</Link>
              <Link href="/rank">排行榜</Link>
              {user ? <Link href="/hongguo">红果片单</Link> : null}
              <Link
                href={
                  user
                    ? `/user/${encodeURIComponent(user.username)}`
                    : "/account"
                }
              >
                我的收藏
              </Link>
            </nav>
            <div className="account-nav">
              {user ? (
                <>
                  <Link href="/notifications">
                    通知{unread > 0 ? <b className="count">{unread}</b> : null}
                  </Link>
                  <Link href={`/user/${encodeURIComponent(user.username)}`}>
                    {user.username}
                  </Link>
                  {user.role === "ADMIN" ? (
                    <Link href="/admin">管理</Link>
                  ) : null}
                </>
              ) : (
                <Link href="/account">登录 / 注册</Link>
              )}
            </div>
          </div>
        </header>
        <div className="page-shell">{children}</div>
        <footer className="site-footer">
          <strong>Hongumi</strong>
          <span>记录每一个故事。</span>
          <Link href="/search">搜索短剧</Link>
          <span>元数据来源：红果短剧 / 番茄小说 · 非官方个人记录工具</span>
        </footer>
      </body>
    </html>
  );
}
