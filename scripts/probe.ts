import "dotenv/config";
import {
  searchSource,
  detailSource,
  seasonCandidates,
  resolveShare,
} from "../src/lib/upstream";
const result = await searchSource("家里家外");
const first = result.items.find((x) => x.title === "家里家外");
const second = result.items.find((x) => x.title === "家里家外2");
if (!first || !second)
  throw new Error("搜索中没有找到验证目标，请检查上游接口");
for (const item of [first, second]) {
  const d = await detailSource(item.sourceId);
  console.log(
    JSON.stringify({
      title: item.title,
      sourceId: item.sourceId,
      producer: item.producer,
      expected: d.episodeCount,
      actual: d.episodes.length,
      first: d.episodes[0].number,
      last: d.episodes.at(-1)?.number,
    }),
  );
}
const related = await seasonCandidates(first);
if (!related.some((x) => x.sourceId === second.sourceId))
  throw new Error("关联搜索未发现已知续作");
console.log("已发现真实续作候选：", related.map((x) => x.title).join("、"));
const shareText =
  process.env.PROBE_SHARE_TEXT ||
  `https://hongguoduanju.com/player/${first.sourceId}`;
if (shareText)
  console.log("分享解析得到源 ID：", await resolveShare(shareText));
if (!process.env.PROBE_SHARE_TEXT)
  console.log(
    "已验证官方播放页链接解析；App 短链文案需设置 PROBE_SHARE_TEXT 另行验证。",
  );
