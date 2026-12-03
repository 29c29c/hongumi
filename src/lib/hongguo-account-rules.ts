import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
export const categories = ["favorite", "reservation", "like"] as const;
export type Category = (typeof categories)[number];
export const categoryLabels: Record<Category, string> = {
  favorite: "收藏",
  reservation: "预约",
  like: "爱心",
};
export type LibraryItem = {
  sourceId: string;
  title: string;
  cover: string;
  summary: string;
  episodeCount: number;
  online: boolean;
};
export type AccountPage = {
  items: LibraryItem[];
  next: string | null;
  complete: boolean;
  unresolved: number;
};
export class AccountError extends Error {
  constructor(
    public kind: "NETWORK" | "AUTH" | "RISK" | "RATE" | "FORMAT" | "EXPIRED",
    message: string,
    public retryAfter = 0,
  ) {
    super(message);
  }
}
export function featureEnabled() {
  return process.env.HONGGUO_ACCOUNT_ENABLED === "true";
}
function key() {
  const hex = process.env.HONGGUO_ACCOUNT_KEY || "";
  if (!/^[a-f\d]{64}$/i.test(hex))
    throw new AccountError("FORMAT", "请配置红果账号加密密钥");
  return Buffer.from(hex, "hex");
}
export function encryptAccount(value: unknown, owner: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(owner));
  const body = Buffer.concat([
    cipher.update(JSON.stringify(value)),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), body]
    .map((b) => b.toString("base64url"))
    .join(".");
}
export function decryptAccount<T>(value: string, owner: string): T {
  try {
    const parts = value.split(".");
    if (parts.length !== 3) throw new Error();
    const [iv, tag, body] = parts.map((s) => Buffer.from(s, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", key(), iv);
    decipher.setAAD(Buffer.from(owner));
    decipher.setAuthTag(tag);
    return JSON.parse(
      Buffer.concat([decipher.update(body), decipher.final()]).toString(),
    );
  } catch {
    throw new AccountError("AUTH", "红果授权无法解密，请重新扫码绑定");
  }
}
export function parseAccountJson(text: string) {
  // Protect all 64-bit integer tokens before JSON.parse, including IDs inside arrays.
  return JSON.parse(
    text.replace(
      /("(?:[^"\\]|\\.)*")|(-?\d{16,})(?=\s*[,}\]])/g,
      (all, quoted, number) => quoted || `"${number}"`,
    ),
  );
}
export const object = (v: unknown): Record<string, any> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, any>)
    : {};
const first = (...values: unknown[]) =>
  (values.find((v) => typeof v === "string" && v.length) as string) || "";
const id = (v: unknown) =>
  typeof v === "string" && /^[1-9]\d{7,29}$/.test(v) ? v : "";
export function parseAccountPage(
  raw: unknown,
  category: Category,
  cursor = "0",
  online = true,
): AccountPage {
  const root = object(raw),
    data = object(root.data);
  const keys =
    category === "favorite"
      ? ["video_shelf_info"]
      : category === "reservation"
        ? ["subscribe_items"]
        : ["action_list", "item_list", "items", "list", "object_list"];
  const field = keys.find((k) => Object.hasOwn(data, k));
  if (!field || (data[field] !== null && !Array.isArray(data[field])))
    throw new AccountError("FORMAT", "片单响应格式未确认，已保留上次数据");
  const rows: unknown[] = data[field] || [],
    items = new Map<string, LibraryItem>();
  let unresolved = 0;
  for (const value of rows) {
    const row = object(value),
      video = object(
        row.video_data || row.subscribe_data || row.video_detail || row,
      );
    const type = Number(video.content_type || row.content_type || 0);
    if (type && ![1004, 1007].includes(type)) {
      unresolved++;
      continue;
    }
    let sourceId = id(video.series_id) || id(row.series_id);
    if (!sourceId && category === "favorite") sourceId = id(row.book_id);
    // An arbitrary liked object/item/vid must never be treated as a whole drama ID.
    if (!sourceId && category === "reservation" && !online && id(row.item_id))
      sourceId = `reservation:${row.item_id}`;
    const title = first(
      video.series_title,
      row.series_title,
      video.title,
      video.book_name,
      row.book_name,
      row.name,
    );
    if (!sourceId || !title) {
      unresolved++;
      continue;
    }
    const cover = first(
      video.series_cover,
      row.series_cover_url,
      video.cover,
      video.cover_url,
      video.thumb_url,
    );
    items.set(sourceId, {
      sourceId,
      title: title.slice(0, 300),
      cover: /^https:\/\//i.test(cover) ? cover.slice(0, 4096) : "",
      summary: first(
        video.series_intro,
        row.series_intro,
        video.video_desc,
        row.abstract,
        row.item_desc,
      ).slice(0, 10000),
      episodeCount: Math.max(
        0,
        Math.min(
          10000,
          Number(
            video.episode_cnt ||
              video.episode_count ||
              video.drama_chapter_number,
          ) || 0,
        ),
      ),
      online: online && type !== 1007,
    });
  }
  if (rows.length && !items.size && category !== "like")
    throw new AccountError("FORMAT", "片单作品结构未确认，已保留上次数据");
  const more = data.has_more ?? data.hasMore ?? root.has_more;
  if (more !== undefined && ![true, false, 0, 1, "0", "1"].includes(more))
    throw new AccountError("FORMAT", "片单分页标志异常");
  const hasMore = [true, 1, "1"].includes(more);
  const nextValue =
    data.next_offset ??
    data.next_cursor ??
    data.cursor ??
    data.offset ??
    root.next_offset;
  const next = nextValue === undefined ? "" : String(nextValue);
  if (hasMore && (!/^\d+$/.test(next) || BigInt(next) <= BigInt(cursor)))
    throw new AccountError("FORMAT", "片单分页游标没有前进");
  const total = Number(data.total ?? data.total_count);
  const complete =
    more !== undefined
      ? !hasMore
      : Number.isSafeInteger(total) &&
        total >= 0 &&
        BigInt(cursor) + BigInt(rows.length) >= BigInt(total);
  return {
    items: [...items.values()],
    next: hasMore ? next : null,
    complete: complete && unresolved === 0,
    unresolved,
  };
}
export function trustedQrUrl(
  value: string,
  base = "https://hongguoduanju.com/",
) {
  const url = new URL(value, base);
  if (
    url.protocol !== "https:" ||
    ![
      "hongguoduanju.com",
      "www.hongguoduanju.com",
      "security.snssdk.com",
    ].includes(url.hostname) ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    !(url.pathname === "/" || url.pathname.startsWith("/passport/"))
  )
    throw new AccountError("FORMAT", "扫码授权地址无效");
  return url;
}
export function qrImage(value: unknown) {
  if (typeof value !== "string" || value.length > 750000)
    throw new AccountError("FORMAT", "二维码格式异常");
  const encoded = value.replace(/^data:image\/(?:png|jpeg);base64,/, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
    throw new AccountError("FORMAT", "二维码格式异常");
  const bytes = Buffer.from(encoded, "base64");
  const png = bytes
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (
    bytes.length > 512 * 1024 ||
    (!png && bytes.subarray(0, 3).toString("hex") !== "ffd8ff")
  )
    throw new AccountError("FORMAT", "二维码图片异常");
  return `data:image/${png ? "png" : "jpeg"};base64,${bytes.toString("base64")}`;
}
export function safeAccountError(error: unknown) {
  return error instanceof AccountError
    ? error.message
    : "红果连接暂时中断，请稍后重试";
}

export function registrationDevice(raw: unknown, cdid: string) {
  const data = object(raw);
  const code = Number(data.code ?? data.Code ?? 0);
  if (code !== 0)
    throw new AccountError(
      "FORMAT",
      "红果设备注册接口拒绝请求，账号绑定尚未完成",
    );
  const readId = (name: string) => {
    const preferred = data[`${name}_str`];
    const candidate =
      preferred === undefined || preferred === null || preferred === ""
        ? data[name]
        : preferred;
    const value =
      typeof candidate === "number" && Number.isSafeInteger(candidate)
        ? String(candidate)
        : candidate;
    return typeof value === "string" && /^[1-9]\d{9,23}$/.test(value)
      ? value
      : "";
  };
  const device_id = readId("device_id"),
    iid = readId("install_id");
  if (!device_id || !iid)
    throw new AccountError(
      "FORMAT",
      "红果设备注册未返回有效身份，账号绑定尚未完成；请勿连续扫码",
    );
  return { device_id, iid, cdid };
}

const identityFields = [
  "biz_user_id",
  "user_id_str",
  "user_id",
  "uid",
] as const;
type ProfileReason =
  | "HG_PROFILE_GUEST"
  | "HG_PROFILE_ID_MISSING"
  | "HG_PROFILE_SHAPE";
export type ProfileDiagnostic = {
  reason: ProfileReason;
  endpoint?: "profile" | "profileMobile";
  dataType: string;
  idFieldTypes: Record<(typeof identityFields)[number], string>;
  loggedIn: boolean | null;
  guest: boolean | null;
};
export class AccountProfileError extends AccountError {
  constructor(public diagnostic: ProfileDiagnostic) {
    const messages: Record<ProfileReason, string> = {
      HG_PROFILE_GUEST:
        "官网扫码已确认，但手机账号接口返回游客身份，尚未完成绑定",
      HG_PROFILE_ID_MISSING:
        "官网扫码已确认，但手机账号资料缺少可用身份，尚未完成绑定",
      HG_PROFILE_SHAPE: "手机账号资料结构暂不兼容，尚未完成绑定",
    };
    super("AUTH", `${messages[diagnostic.reason]}（${diagnostic.reason}）`);
  }
}
function profileFlag(value: unknown): boolean | null {
  if (value === true || value === 1 || value === "1" || value === "true")
    return true;
  if (value === false || value === 0 || value === "0" || value === "false")
    return false;
  return null;
}
export function accountProfile(raw: unknown) {
  const root = object(raw),
    data = object(root.data);
  const typeOf = (value: unknown) =>
    value === undefined
      ? "absent"
      : value === null
        ? "null"
        : Array.isArray(value)
          ? "array"
          : typeof value;
  const diagnostic: ProfileDiagnostic = {
    reason: "HG_PROFILE_ID_MISSING",
    dataType: typeOf(root.data),
    idFieldTypes: Object.fromEntries(
      identityFields.map((field) => [field, typeOf(data[field])]),
    ) as ProfileDiagnostic["idFieldTypes"],
    loggedIn: profileFlag(data.is_login),
    guest: profileFlag(data.is_guest),
  };
  if (typeOf(root.data) !== "object")
    throw new AccountProfileError({
      ...diagnostic,
      reason: "HG_PROFILE_SHAPE",
    });
  if (diagnostic.loggedIn === false || diagnostic.guest === true)
    throw new AccountProfileError({
      ...diagnostic,
      reason: "HG_PROFILE_GUEST",
    });
  // Mobile profile IDs may be numeric or opaque server-issued strings. Keep the
  // returned identity; never infer it from device IDs or encrypted UID cookies.
  const uid = identityFields
    .map((field) => {
      const value = data[field];
      if (typeof value === "number")
        return Number.isSafeInteger(value) && value > 0 ? String(value) : "";
      return typeof value === "string" &&
        /^[A-Za-z0-9#_+./=-]{1,512}$/.test(value) &&
        !(/^[+-]?\d+$/.test(value) && BigInt(value) <= 0n) &&
        !["-1", "null", "undefined", "guest", "anonymous"].includes(
          value.toLowerCase(),
        )
        ? value
        : "";
    })
    .find(Boolean);
  if (!uid) throw new AccountProfileError(diagnostic);
  return {
    uid,
    name: (typeof data.user_name === "string" && data.user_name
      ? data.user_name
      : typeof data.name === "string" && data.name
        ? data.name
        : "红果用户"
    ).slice(0, 200),
  };
}
