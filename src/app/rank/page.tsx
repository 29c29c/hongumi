import Link from "next/link";
import { currentUser } from "@/lib/auth";
import CatalogueList from "@/components/catalogue-list";
import RankingTags from "@/components/ranking-tags";
export const metadata = { title: "排行榜" };
export default async function Ranking({
  searchParams,
}: {
  searchParams: Promise<{
    type?: string;
    sort?: string;
    page?: string;
    tag?: string;
  }>;
}) {
  const [input, user] = await Promise.all([searchParams, currentUser()]);
  const type = input.type === "novel" ? "novel" : "season";
  return (
    <>
      <div className="page-heading">
        <h1>{type === "novel" ? "小说" : "短剧"}排行榜</h1>
        <span className="muted">每个故事，都有它的位置。</span>
      </div>
      <nav className="tabs" aria-label="排行榜类型">
        <Link className={type === "season" ? "active" : ""} href="/rank">
          短剧
        </Link>
        <Link
          className={type === "novel" ? "active" : ""}
          href="/rank?type=novel"
        >
          小说
        </Link>
      </nav>
      <div className="two-columns">
        <main>
          <RankingTags type={type} tag={input.tag} sort={input.sort} />
          <CatalogueList
            type={type}
            input={input}
            viewerId={user?.id}
            ranking
          />
        </main>
        <aside>
          <h2>关于排行榜</h2>
          <p className="muted">
            本站已收录条目均可入榜，零收藏、零评分条目也会展示。
          </p>
          <p className="muted">
            标签来自已同步的来源资料，缺失时不按剧名猜测。筛选后的排名按当前标签范围计算。
          </p>
          <p className="muted">
            评分按公开评分的平均分排序，同分先比较评分人数，再比较收藏人数；无评分条目排在后面。
          </p>
          <p className="muted">
            最热按公开收藏人数排序，含所有收藏状态。私密收藏和评分不计入公开统计。
          </p>
          <p className="muted">
            悬停或点击收藏按钮，即可标记状态。状态与评分、评价、进度分别保存。
          </p>
          <Link href={type === "novel" ? "/search?type=novel" : "/search"}>
            发现更多{type === "novel" ? "小说" : "短剧"} →
          </Link>
        </aside>
      </div>
    </>
  );
}
