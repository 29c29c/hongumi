import { normalize, seasonTitleOrder, type OfficialIdentity } from "./rules";

export type RepairSeason = {
  id: string; sourceId: string; seriesId: string; title: string; producer: string;
  number: number; explicitNumber: boolean; identity?: OfficialIdentity;
};
export type RepairSeries = { id: string; title: string; producer: string; createdAt: string; seasons: RepairSeason[] };
export type RepairEvidence = { series: RepairSeries[]; rejected: { seriesId: string; sourceId: string }[] };
export function localIdentity(metadata: unknown): OfficialIdentity | undefined {
  const v = (metadata as { identity?: OfficialIdentity } | null)?.identity;
  return v && typeof v.albumId === "string" && v.albumId.length > 0 && Number.isInteger(v.index) && v.index >= 1 && v.index <= 99
    ? { albumId: v.albumId, index: v.index, contentType: v.contentType || "", aiType: v.aiType || "" } : undefined;
}
export function proposedNumber(s: RepairSeason) {
  return s.identity?.index ?? (s.explicitNumber ? s.number : seasonTitleOrder(s.title).number);
}
export function preferredTarget(series: RepairSeries[]) {
  return [...series].sort((a, b) => Math.min(...a.seasons.map(proposedNumber)) - Math.min(...b.seasons.map(proposedNumber))
    || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0].id;
}
export function repairGroups(series: RepairSeries[]) {
  series = series.filter(s => s.seasons.length > 0);
  const parents = new Map(series.map(s => [s.id, s.id]));
  function root(id: string): string { const p = parents.get(id)!; if (p === id) return id; const r = root(p); parents.set(id, r); return r; }
  const keys = new Map<string, string>();
  for (const s of series) {
    const labels = new Set([`title:${normalize(seasonTitleOrder(s.title).base)}`, ...s.seasons.map(x => `title:${normalize(seasonTitleOrder(x.title).base)}`), ...s.seasons.flatMap(x => x.identity ? [`album:${x.identity.albumId}`] : [])]);
    for (const key of labels) {
      if (key === "title:") continue;
      const old = keys.get(key);
      if (old) parents.set(root(s.id), root(old)); else keys.set(key, s.id);
    }
  }
  const groups = new Map<string, RepairSeries[]>();
  for (const s of series) { const key = root(s.id); groups.set(key, [...(groups.get(key) || []), s]); }
  return [...groups.values()].filter(g => g.length > 1);
}
export function assessRepair(evidence: RepairEvidence, targetId: string, items?: { id: string; number: number }[]) {
  const target = evidence.series.find(s => s.id === targetId);
  if (!target) throw new Error("目标不属于此扫描组");
  const all = evidence.series.flatMap(s => s.seasons);
  const selected = items ? all.filter(s => items.some(i => i.id === s.id)) : all;
  const resulting = [...all.filter(s => s.seriesId === targetId && !selected.some(x => x.id === s.id)), ...selected];
  const reasons: string[] = [];
  const values = resulting.map(s => ({ s, n: items?.find(i => i.id === s.id)?.number ?? proposedNumber(s) }));
  if (new Set(values.map(x => x.n)).size !== values.length) reasons.push("季度编号冲突");
  const ids = new Set(resulting.flatMap(s => s.identity ? [s.identity.albumId] : []));
  if (ids.size > 1) reasons.push("官方合集 ID 不同");
  for (const field of ["contentType", "aiType"] as const)
    if (new Set(resulting.flatMap(s => s.identity?.[field] ? [s.identity[field]] : [])).size > 1) reasons.push("官方内容类型不同");
  const producers = new Set(resulting.map(s => normalize(s.producer || evidence.series.find(x => x.id === s.seriesId)?.producer || "")).filter(Boolean));
  // Include the series producer as well: a stale family label cannot conceal a disagreement.
  for (const s of evidence.series.filter(s => s.id === targetId || selected.some(x => x.seriesId === s.id)))
    if (s.producer) producers.add(normalize(s.producer));
  if (producers.size > 1) reasons.push("制作方不同");
  if (evidence.rejected.some(r => r.seriesId === targetId && selected.some(s => s.sourceId === r.sourceId))) reasons.push("已有人工拒绝记录");
  if (reasons.length) return { level: "CONFLICT", reason: [...new Set(reasons)].join("；") };
  const official = resulting.length > 1 && resulting.every(s => s.identity) && ids.size === 1;
  const bases = new Set(resulting.map(s => normalize(seasonTitleOrder(s.title).base)));
  const missing = resulting.some(s => !normalize(s.producer));
  const unclear = resulting.some(s => { const p = seasonTitleOrder(s.title); return !s.identity && (!p.explicit && !(p.number === 1 && !p.numbered)); });
  const manualMismatch = !items && resulting.some(s => s.explicitNumber && seasonTitleOrder(s.title).numbered && s.number !== seasonTitleOrder(s.title).number && !s.identity);
  if (official) return { level: "HIGH", reason: "本地官方合集一致、内容类型和季号无冲突" };
  if (bases.size === 1 && !missing && !unclear && !manualMismatch && resulting.some(s => seasonTitleOrder(s.title).explicit))
    return { level: "HIGH", reason: "基础剧名、制作方和明确季号匹配" };
  return { level: "REVIEW", reason: ["需要人工判断", missing && "缺少制作方", unclear && "裸数字或季度身份不明确", manualMismatch && "已有季号与标题不同", bases.size > 1 && "基础剧名不同"].filter(Boolean).join("；") };
}
