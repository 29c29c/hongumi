import { z } from "zod";

export const fanqieId = z
  .string()
  .regex(/^\d{10,30}$/, "需要有效的番茄作品 ID");
// Preserve long integer tokens before JSON.parse, including JSON embedded in strings.
export function losslessJson(text: string): any {
  return JSON.parse(
    text.replace(
      /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
      (token) =>
        token.startsWith('"') ||
        !/^-?\d+$/.test(token) ||
        Number.isSafeInteger(Number(token))
          ? token
          : JSON.stringify(token),
    ),
  );
}
export function novelInput(text: string) {
  const value = text.trim();
  if (/^\d+$/.test(value)) return fanqieId.parse(value);
  const links = value.match(/https?:\/\/[^\s<>]+/g) || [];
  for (const link of links) {
    const u = new URL(link);
    if (
      u.protocol === "https:" &&
      ["fanqienovel.com", "www.fanqienovel.com"].includes(u.hostname)
    ) {
      const m = u.pathname.match(/^\/page\/(\d+)\/?$/);
      if (m) return fanqieId.parse(m[1]);
    }
  }
  throw new Error(
    "请粘贴番茄官网作品链接（/page/作品ID）或作品 ID；App 短链请先打开后复制官网链接",
  );
}
export function officialRelations(value: unknown, types: string[]) {
  if (value == null || value === "") return [];
  const root = typeof value === "string" ? losslessJson(value) : value;
  if (!root || typeof root !== "object" || Array.isArray(root))
    throw new Error("官方关联格式异常");
  const ids = new Set<string>();
  // These namespaces are the observed Fanqie and Hongguo application IDs.
  for (const app of ["1967", "8662"]) {
    const group = root[app];
    if (!group) continue;
    for (const type of types) {
      const list = group[type];
      if (list === undefined) continue;
      if (!Array.isArray(list)) throw new Error("官方关联列表异常");
      for (const id of list)
        ids.add(
          fanqieId.parse(
            typeof id === "number" && Number.isSafeInteger(id)
              ? String(id)
              : id,
          ),
        );
    }
  }
  return [...ids];
}
export const readingStatuses = {
  WISH: "想读",
  DOING: "在读",
  DONE: "读过",
  ON_HOLD: "搁置",
  DROPPED: "抛弃",
};
