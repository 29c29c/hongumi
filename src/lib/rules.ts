export const statuses = {
  WISH: "想看",
  DOING: "在看",
  DONE: "看过",
  ON_HOLD: "搁置",
  DROPPED: "抛弃",
} as const;
const digits: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
function numeral(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  let total = 0,
    current = 0;
  for (const c of s) {
    if (c === "十" || c === "百") {
      total += (current || 1) * (c === "十" ? 10 : 100);
      current = 0;
    } else if (c in digits) current = digits[c];
    else return NaN;
  }
  return total + current;
}
export function normalize(s: string) {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "");
}
export function parseSeason(title: string) {
  const text = title.normalize("NFKC").trim();
  // Explicit season labels may be bracketed, or followed by a sequel subtitle.
  // Keep years, episode counts and numbers inside the actual title intact.
  const m =
    /^(.*?)[\s:：·_-]*[([【]?\s*(?:第?([零〇一二两三四五六七八九十百\d]+)[季部]|(?:第)?([零〇一二两三四五六七八九十百\d]+)(?=[)\]】])|(?<![a-z])season\s*(\d+)|(?<![a-z])s\s*(\d+))\s*[)\]】]?(?:\s*[:：·—-]\s*.+)?$/i.exec(text);
  const number = m ? numeral(m[2] || m[3] || m[4] || m[5]) : 1;
  const explicit = Boolean(m && m[1].trim() && number >= 1 && number <= 99);
  return {
    base: explicit ? m![1].trim() : text,
    number: explicit ? number : 1,
    explicit,
  };
}
export function matchSeason(
  series: { title: string; producer: string },
  candidate: { title: string; producer: string },
  occupied: number[],
) {
  const p = parseSeason(candidate.title);
  if (!p.explicit) return { auto: false, reason: "季度编号不明确" };
  if (normalize(p.base) !== normalize(series.title))
    return { auto: false, reason: "基础剧名不完全一致" };
  if (!normalize(series.producer) || !normalize(candidate.producer))
    return { auto: false, reason: "缺少制作方" };
  if (normalize(series.producer) !== normalize(candidate.producer))
    return { auto: false, reason: "制作方不同" };
  if (occupied.includes(p.number))
    return { auto: false, reason: "季度编号冲突" };
  return { auto: true, reason: "剧名、制作方与明确季数匹配" };
}
export function scheduleSlot(now = new Date()) {
  const beijing = new Date(now.getTime() + 8 * 3600_000);
  const slot = Math.floor(beijing.getUTCHours() / 6) * 6;
  return `${beijing.toISOString().slice(0, 10)}-${String(slot).padStart(2, "0")}`;
}
export function mayRead(
  isPrivate: boolean,
  ownerId: string,
  viewerId?: string,
) {
  return !isPrivate || ownerId === viewerId;
}

export type OfficialIdentity = {
  albumId: string;
  index: number;
  contentType: string;
  aiType: string;
};
// Bare suffixes are useful for naming and ordering, but alone are not proof of
// membership. matchSeason still requires an explicit season label.
export function seasonTitleOrder(title: string) {
  const parsed = parseSeason(title);
  if (parsed.explicit) return { ...parsed, numbered: true };
  const text = title.normalize("NFKC").trim();
  const match = /^(.*?[^\d])([1-9]\d?)$/.exec(text);
  return match && match[1].trim()
    ? { base: match[1].replace(/[\s:：·_-]+$/, "").trim(), number: Number(match[2]), explicit: false, numbered: true }
    : { ...parsed, numbered: false };
}
export function relationBase(title: string) {
  return seasonTitleOrder(title).base;
}
export function canonicalSeriesTitle(
  current: string,
  seasons: { title: string; number: number }[],
) {
  // Preserve deliberately chosen series names unless they name a season of
  // this family. Never use an unapproved candidate to rename another family.
  const base = relationBase(current);
  const family = seasons.filter(s => normalize(relationBase(s.title)) === normalize(base));
  const ordered = family.map(s => ({ ...s, parsed: seasonTitleOrder(s.title) }))
    .sort((a, b) => Number(a.parsed.numbered) - Number(b.parsed.numbered)
      || a.parsed.number - b.parsed.number || a.number - b.number
      || a.title.localeCompare(b.title));
  return ordered[0]?.parsed.base || base;
}
export function matchRelation(
  current: OfficialIdentity | undefined,
  candidateIdentity: OfficialIdentity | undefined,
  series: { title: string; producer: string },
  candidate: { title: string; producer: string },
  occupied: number[],
) {
  if (current && candidateIdentity) {
    if (current.albumId !== candidateIdentity.albumId)
      return { auto: false, reason: "官方合集 ID 不同" };
    if (
      (current.contentType &&
        candidateIdentity.contentType &&
        current.contentType !== candidateIdentity.contentType) ||
      (current.aiType &&
        candidateIdentity.aiType &&
        current.aiType !== candidateIdentity.aiType)
    )
      return { auto: false, reason: "官方内容类型不同" };
    if (occupied.includes(candidateIdentity.index))
      return { auto: false, reason: "官方季度编号冲突" };
    return {
      auto: true,
      reason: "官方 related_album_id 和 season_index 已确认",
    };
  }
  return matchSeason(series, candidate, occupied);
}
