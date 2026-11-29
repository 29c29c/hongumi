import { normalize, parseSeason, relationBase } from "./rules";

function chinese(n: number) {
  const digits = "零一二三四五六七八九";
  return n < 10 ? digits[n] : `${n >= 20 ? digits[Math.floor(n / 10)] : ""}十${n % 10 ? digits[n % 10] : ""}`;
}

// These queries enumerate candidates; they never establish a series relation.
export function searchQueries(title: string, known: number[] = []) {
  const base = relationBase(title).normalize("NFKC").trim();
  const current = Math.max(parseSeason(title).number, ...known, 1);
  const numbers = [...new Set([1, 2, Math.max(1, current - 1), current, Math.min(99, current + 1)])];
  return [...new Set([
    base,
    ...base.split(/[:：]|之/).filter((part) => normalize(part).length >= 4),
    `${base}第`,
    ...numbers.flatMap((n) => [`${base}第${chinese(n)}季`, `${base}第${n}季`, `${base}${n}`]),
    `${base}第${chinese(Math.min(99, current + 1))}部`,
  ])].filter((q) => q !== title);
}

export function titleRelevance(query: string, title: string) {
  const q = normalize(relationBase(query)), t = normalize(relationBase(title));
  if (q === t) return 2;
  return q.length >= 4 && t.includes(q) ? 1 : 0;
}
