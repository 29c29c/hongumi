import { createHash, randomUUID } from "node:crypto";
import { db } from "./db";
import {
  AccountError,
  AccountProfileError,
  accountProfile,
  object,
  parseAccountJson,
  parseAccountPage,
  qrImage,
  registrationDevice,
  trustedQrUrl,
  type Category,
} from "./hongguo-account-rules";
export type Credentials = {
  cookies: { name: string; value: string; host: string }[];
  token: string;
  device?: { device_id: string; iid: string; cdid: string };
};
export type QrContext = Credentials & { qrToken?: string };
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const cookieNames = new Set([
  "sessionid",
  "sessionid_ss",
  "sid_tt",
  "sid_guard",
  "sid_ucp_v1",
  "ssid_ucp_v1",
  "tt_sessionid",
  "uid_tt",
  "uid_tt_ss",
  "passport_csrf_token",
  "passport_csrf_token_default",
  "passport_auth_status",
  "passport_auth_status_ss",
]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function safeFetch(input: string | URL, init?: RequestInit) {
  try {
    return await fetch(input, init);
  } catch {
    throw new AccountError("NETWORK", "红果连接暂时中断，请稍后重试");
  }
}
const interval = () =>
  Math.max(1000, Number(process.env.HONGGUO_ACCOUNT_INTERVAL_MS) || 1000);
export async function pacedAccount<T>(
  uid: string,
  action: () => Promise<T>,
): Promise<T> {
  const lease = randomUUID();
  const uidGate = `uid:${createHash("sha256").update(uid).digest("hex")}`;
  // A DB lease covers all web/worker processes. Requests time out well before this expires.
  for (let n = 0; n < 90; n++) {
    const acquired = await db.$transaction(async (tx) => {
      await tx.hongguoGate.createMany({
        data: [{ key: "account-global" }],
        skipDuplicates: true,
      });
      const now = new Date();
      const row = await tx.hongguoGate.updateMany({
        where: {
          key: "account-global",
          nextAt: { lte: now },
          OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
        },
        data: { lease, lockedUntil: new Date(Date.now() + 120000) },
      });
      return row.count > 0;
    });
    if (!acquired) {
      const globalGate = await db.hongguoGate.findUnique({
        where: { key: "account-global" },
        select: { nextAt: true },
      });
      if (globalGate && globalGate.nextAt.getTime() > Date.now() + 5000)
        throw new AccountError(
          "RATE",
          "红果请求正在冷却，请稍后手动重试",
          globalGate.nextAt.getTime() - Date.now(),
        );
      await sleep(1000);
      continue;
    }
    let nextAt = Date.now() + interval();
    const heartbeat = setInterval(() => {
      void db.hongguoGate
        .updateMany({
          where: { key: "account-global", lease },
          data: { lockedUntil: new Date(Date.now() + 120000) },
        })
        .catch(() => {});
    }, 30000);
    heartbeat.unref();
    try {
      const gate = await db.hongguoGate.findUnique({
        where: { key: uidGate },
      });
      if (gate && gate.nextAt > new Date())
        throw new AccountError(
          "RATE",
          "红果请求正在冷却，请稍后手动同步",
          gate.nextAt.getTime() - Date.now(),
        );
      return await action();
    } catch (error) {
      if (
        error instanceof AccountError &&
        ["RATE", "RISK"].includes(error.kind)
      ) {
        nextAt = Date.now() + Math.max(1800000, error.retryAfter);
        await db.hongguoGate.upsert({
          where: { key: uidGate },
          create: { key: uidGate, nextAt: new Date(nextAt) },
          update: { nextAt: new Date(nextAt) },
        });
      }
      throw error;
    } finally {
      clearInterval(heartbeat);
      await db.hongguoGate.updateMany({
        where: { key: "account-global", lease },
        data: {
          lease: null,
          lockedUntil: null,
          nextAt: new Date(Math.max(nextAt, Date.now() + interval())),
        },
      });
    }
  }
  throw new AccountError("NETWORK", "红果请求排队超时，请稍后重试");
}
export async function responseText(res: Response, max = 4 * 1024 * 1024) {
  if (res.status === 429) {
    const h = res.headers.get("retry-after") || "";
    const ms = /^\d+$/.test(h)
      ? Number(h) * 1000
      : Math.max(0, Date.parse(h) - Date.now());
    throw new AccountError(
      "RATE",
      "红果请求受限，已暂停，请冷却后手动重试",
      Number.isFinite(ms) ? ms : 1800000,
    );
  }
  if ([401, 403].includes(res.status))
    throw new AccountError(
      "AUTH",
      "红果授权失效或访问受限，请在官方 App 检查后重新授权",
    );
  if (!res.ok)
    throw new AccountError(
      res.status >= 500 ? "NETWORK" : "FORMAT",
      "红果接口暂时不可用",
    );
  const reader = res.body?.getReader();
  if (!reader) throw new AccountError("FORMAT", "红果返回空响应");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max)
        throw new AccountError("FORMAT", "红果响应超过安全上限，同步未完成");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const text = Buffer.concat(chunks).toString();
  if (!text.trim())
    throw new AccountError("FORMAT", "红果返回异常空响应，已保留上次数据");
  return text;
}
export function checkAccountResponse(raw: unknown) {
  const j = object(raw),
    d = object(j.data);
  const codes = [j.code, j.status_code, d.error_code]
    .filter((c) => c !== undefined)
    .map(Number);
  const code = codes.find((c) => c !== 0) ?? codes[0] ?? -1;
  const msg = String(d.description || j.message || j.msg || "").toLowerCase();
  if (
    d.captcha ||
    /captcha|verify|验证|风控|risk|频繁/.test(msg) ||
    [110001, 110002, 110003, 1105, 2046].includes(code)
  )
    throw new AccountError(
      "RISK",
      "红果要求安全验证或限制访问，已暂停，请在官方 App 处理",
    );
  if (code === 2035)
    throw new AccountError("EXPIRED", "二维码已过期，请重新扫码");
  if (
    [401, 403, 8, 1001].includes(code) ||
    /未登录|not login|unauthor|session.*expir/.test(msg)
  )
    throw new AccountError("AUTH", "红果授权已失效，请重新扫码");
  if (code !== 0)
    throw new AccountError("FORMAT", "红果未返回有效账号数据，请稍后重试");
  return j;
}
function qrParams() {
  return new URLSearchParams({
    aid: "513755",
    next: "https://hongguoduanju.com/",
    language: "zh",
    is_from_ttaccountsdk: "1",
    passport_jssdk_version: "2.4.13",
    passport_jssdk_type: "normal",
    account_sdk_source: "web",
  });
}
async function qrGet(url: URL, context: QrContext) {
  trustedQrUrl(url.href);
  const cookies = context.cookies
    .filter((c) => c.host === url.hostname)
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  const res = await safeFetch(url, {
    headers: {
      "User-Agent": UA,
      Origin: "https://hongguoduanju.com",
      Referer: "https://hongguoduanju.com/",
      Accept: "application/json",
      ...(cookies ? { Cookie: cookies } : {}),
    },
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  for (const part of res.headers.getSetCookie()) {
    const pair = part.split(";", 1)[0],
      eq = pair.indexOf("="),
      name = pair.slice(0, eq),
      value = pair.slice(eq + 1);
    if (
      eq < 1 ||
      !cookieNames.has(name) ||
      /[\r\n;]/.test(value) ||
      value.length > 8192
    )
      continue;
    context.cookies = context.cookies.filter(
      (c) => !(c.name === name && c.host === url.hostname),
    );
    if (!/max-age=0\b/i.test(part))
      context.cookies.push({ name, value, host: url.hostname });
  }
  const token = res.headers.get("x-tt-token");
  if (token && token.length <= 8192 && !/[\r\n]/.test(token))
    context.token = token;
  return res;
}
export async function createOfficialQr(): Promise<{
  context: QrContext;
  image: string;
  expiresAt: Date;
}> {
  const context: QrContext = { cookies: [], token: "" };
  const data = await pacedAccount("qr", async () =>
    object(
      checkAccountResponse(
        parseAccountJson(
          await responseText(
            await qrGet(
              new URL(
                `/passport/web/get_qrcode/?${qrParams()}`,
                "https://hongguoduanju.com",
              ),
              context,
            ),
          ),
        ),
      ).data,
    ),
  );
  if (typeof data.token !== "string" || !data.token || data.token.length > 8192)
    throw new AccountError("FORMAT", "官网没有返回有效二维码");
  context.qrToken = data.token;
  const time = Number(data.expire_time) * 1000;
  return {
    context,
    image: qrImage(data.qrcode),
    expiresAt: new Date(
      Math.min(
        Date.now() + 300000,
        time > Date.now() ? time : Date.now() + 120000,
      ),
    ),
  };
}
export async function pollOfficialQr(context: QrContext) {
  const params = qrParams();
  params.set("token", context.qrToken!);
  const data = await pacedAccount("qr", async () =>
    object(
      checkAccountResponse(
        parseAccountJson(
          await responseText(
            await qrGet(
              new URL(
                `/passport/web/check_qrconnect/?${params}`,
                "https://hongguoduanju.com",
              ),
              context,
            ),
          ),
        ),
      ).data,
    ),
  );
  const state = String(data.status);
  if (state === "expired")
    throw new AccountError("EXPIRED", "二维码已过期，请重新扫码");
  if (!["new", "scanned", "confirmed"].includes(state))
    throw new AccountError("FORMAT", "扫码状态异常，请重新扫码");
  if (state !== "confirmed") return { state, context };
  if (data.redirect_url) {
    let url = trustedQrUrl(String(data.redirect_url));
    let done = false;
    for (let n = 0; n < 6; n++) {
      const reply = await pacedAccount("qr", () => qrGet(url, context));
      if ([301, 302, 303, 307, 308].includes(reply.status)) {
        await reply.body?.cancel();
        url = trustedQrUrl(reply.headers.get("location") || "", url.href);
        continue;
      }
      await responseText(reply);
      done = true;
      break;
    }
    if (!done) throw new AccountError("FORMAT", "扫码授权跳转未完成，请重试");
  }
  if (
    !context.token &&
    !context.cookies.some((c) =>
      /^(sessionid|sessionid_ss|sid_tt|sid_guard|tt_sessionid)$/.test(c.name),
    )
  )
    throw new AccountError("AUTH", "扫码已确认，但未取得可用账号授权");
  return { state, context };
}
async function registerDevice(): Promise<NonNullable<Credentials["device"]>> {
  const request = await prepareAccountRequest({ action: "registerDevice" });
  const url = new URL(request.url);
  if (
    url.protocol !== "https:" ||
    url.host !== "log5-applog-lf.fqnovel.com" ||
    url.pathname !== "/service/2/device_register/" ||
    url.username ||
    url.password ||
    request.method !== "POST" ||
    typeof request.cdid !== "string" ||
    !/^[a-f\d-]{36}$/i.test(request.cdid) ||
    typeof request.body !== "string" ||
    request.body.length > 1000000 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(request.body)
  ) {
    throw new AccountError(
      "FORMAT",
      "设备注册请求格式异常，请更新红果数据服务",
    );
  }
  const body = Buffer.from(request.body, "base64");
  if (
    body.subarray(0, 6).toString("hex") !== "746305100000" ||
    object(request.headers)["Content-Type"] !==
      "application/octet-stream;tt-data=a"
  ) {
    throw new AccountError(
      "FORMAT",
      "设备注册请求缺少加密封装，请更新红果数据服务",
    );
  }
  return pacedAccount("qr", async () => {
    const text = await responseText(
      await safeFetch(url, {
        method: "POST",
        headers: request.headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(12000),
        cache: "no-store",
      }),
    );
    const raw = object(parseAccountJson(text));
    if (
      raw.code !== undefined ||
      raw.Code !== undefined ||
      raw.data?.error_code !== undefined
    ) {
      checkAccountResponse({ ...raw, code: raw.code ?? raw.Code ?? 0 });
    }
    return registrationDevice(raw, request.cdid);
  });
}
let apiKey = "";
async function prepareAccountRequest(payload: Record<string, unknown>) {
  const base = process.env.HONGGUO_URL || "http://127.0.0.1:8000";
  if (!apiKey && !process.env.HONGGUO_API_KEY) {
    const r = await safeFetch(new URL("/api-key", base), {
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    const data = await r.json();
    if (!r.ok || typeof data.api_key !== "string")
      throw new AccountError("FORMAT", "内部账号签名服务未就绪");
    apiKey = data.api_key;
  }
  const reply = await safeFetch(new URL("/account-sign", base), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.HONGGUO_API_KEY || apiKey,
    },
    body: JSON.stringify({
      ...payload,
    }),
    signal: AbortSignal.timeout(5000),
    cache: "no-store",
  });
  if (!reply.ok) {
    if ([401, 403].includes(reply.status)) apiKey = "";
    throw new AccountError("FORMAT", "请更新并重启红果数据服务以启用账号签名");
  }
  return await reply.json();
}

export async function readOfficialAccount(
  credentials: Credentials,
  uid: string,
  action: "profile" | "profileMobile" | Category,
  cursor = "0",
  online = true,
) {
  credentials.device ||= await registerDevice();
  const signed = await prepareAccountRequest({
      action,
      device: credentials.device,
      cursor,
      online,
    }),
    url = new URL(signed.url);
  const expected: Record<string, string> = {
    profile: "/reading/user/info/v1/",
    profileMobile: "/reading/user/info/v",
    favorite: "/reading/bookapi/bookshelf/video/info/v1/",
    reservation: "/reading/user/subscribe/list/v0/",
    like: "/reading/ugc/action/mget/v",
  };
  if (
    url.protocol !== "https:" ||
    url.host !==
      (action === "like"
        ? "reading.snssdk.com"
        : "api5-normal-sinfonlinea.fqnovel.com") ||
    url.pathname !== expected[action] ||
    url.username ||
    url.password
  )
    throw new AccountError("FORMAT", "账号签名地址异常");
  // Explicit transfer to the fixed mobile API only. The signer never sees these headers.
  const cookies = [
    ...new Map(credentials.cookies.map((c) => [c.name, c.value])).entries(),
  ]
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  const text = await pacedAccount(uid, async () =>
    checkAccountResponse(
      parseAccountJson(
        await responseText(
          await safeFetch(url, {
            headers: {
              ...signed.headers,
              Cookie: cookies,
              ...(credentials.token ? { "x-tt-token": credentials.token } : {}),
            },
            redirect: "error",
            signal: AbortSignal.timeout(15000),
            cache: "no-store",
          }),
        ),
      ),
    ),
  );
  return text;
}
export async function readAccountPage(
  credentials: Credentials,
  uid: string,
  category: Category,
  cursor = "0",
  online = true,
) {
  return parseAccountPage(
    await readOfficialAccount(credentials, uid, category, cursor, online),
    category,
    cursor,
    online,
  );
}
export async function verifyOfficialAccount(
  credentials: Credentials,
  readProfile: typeof readOfficialAccount = readOfficialAccount,
  readPage: typeof readAccountPage = readAccountPage,
) {
  let profile: ReturnType<typeof accountProfile> | undefined;
  let rejected: AccountProfileError | undefined;
  // The QR reference uses /info/v; the general account reader uses /info/v1/.
  // Permit one fixed-path compatibility read after a successful HTTP/business
  // response lacks a usable identity. Transport/auth/risk errors stop immediately.
  for (const endpoint of ["profile", "profileMobile"] as const) {
    const raw = await readProfile(credentials, "qr", endpoint);
    try {
      profile = accountProfile(raw);
      break;
    } catch (error) {
      if (!(error instanceof AccountProfileError)) throw error;
      error.diagnostic.endpoint = endpoint;
      rejected = error;
    }
  }
  if (!profile) throw rejected!;
  const { uid, name } = profile;
  let readable = false;
  for (const category of ["favorite", "reservation", "like"] as const) {
    try {
      await readPage(credentials, uid, category);
      readable = true;
      break;
    } catch (e) {
      if (
        e instanceof AccountError &&
        ["AUTH", "RISK", "RATE"].includes(e.kind)
      )
        throw e;
    }
  }
  if (!readable)
    throw new AccountError(
      "FORMAT",
      "扫码已确认，但三类片单均暂不可读，请稍后重试",
    );
  return {
    uid,
    name,
    credentials,
  };
}
