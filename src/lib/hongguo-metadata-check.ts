import { z } from "zod";

// Only allow fixed diagnostic categories and bounded counts across the service
// boundary. Neither raw upstream text nor identifiers belong in import errors.
const reasons = {
  DRAMA_MISS: "剧集分类暂未找到这部作品，无法交叉核对集数",
  GENERAL_MISS: "综合搜索暂未找到这部作品，无法交叉核对集数",
  SEARCH_MISS: "两类搜索均未命中，官网也未能核实这部作品",
  OFFICIAL_ID: "官网作品 ID 与片单不一致",
  OFFICIAL_FIRST: "官网首集 ID 与分享页不一致",
  OFFICIAL_COUNT: "官网集数与分享页分集列表不一致",
  SHARE_ID: "分享页作品 ID 与片单不一致",
  DETAIL_ID: "详情作品 ID 与片单不一致",
  SEARCH_ID: "搜索结果中的作品 ID 相互冲突",
  FIRST_MISSING: "搜索结果未提供首集 ID",
  FIRST_CONFLICT: "搜索结果的首集 ID 与分享页不一致",
  COUNT_CONFLICT: "搜索集数与分享页分集列表不一致",
  INVALID_SHARE: "分享页缺少有效的剧名、集数或分集列表",
  INVALID_DETAIL: "详情缺少有效的作品资料",
  DETAIL_COUNT: "详情标称集数与分集列表不一致",
  INVALID_ID: "分集 ID 无效",
  DUPLICATE_ID: "分集 ID 重复",
  DUPLICATE_INDEX: "分集编号重复",
  INVALID_INDEX: "分集编号无效或不连续",
};
const labels = {
  declared: "分享页标称",
  detail: "详情标称",
  listed: "分集列表",
  unique: "去重后",
  drama: "剧集分类",
  general: "综合搜索",
  official: "红果官网",
};
const count = z.number().int().min(0).max(10000).optional();
const schema = z.object({
  reason: z.enum(Object.keys(reasons) as (keyof typeof reasons)[]),
  declared: count, detail: count, listed: count, unique: count, drama: count, general: count, official: count,
});
export type MetadataCheck = z.infer<typeof schema>;

export function parseMetadataCheck(value: unknown) {
  return schema.safeParse(value).data;
}

export function describeMetadataCheck(check: MetadataCheck) {
  const parts = [reasons[check.reason]];
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
    if (check[key] !== undefined) parts.push(`${labels[key]} ${check[key]} 集`);
  }
  return parts.join("，");
}
