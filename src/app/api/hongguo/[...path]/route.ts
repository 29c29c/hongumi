import { NextRequest, NextResponse } from "next/server";
import { sessionUser, SESSION_COOKIE } from "@/lib/auth";
import { db } from "@/lib/db";
import { z } from "zod";
import {
  startQr,
  cancelQr,
  unbindHongguo,
  requestHongguoSync,
  requestHongguoImport,
  retryHongguoImport,
  hongguoAccountState,
  hongguoLibrary,
} from "@/lib/hongguo-account";
import { safeAccountError, AccountError } from "@/lib/hongguo-account-rules";
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
const identifier = z.string().min(1).max(160);
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const user = await sessionUser(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) return json({ error: "请先登录" }, 401);
  const path = (await params).path;
  try {
    if (path.join("/") === "account")
      return json(await hongguoAccountState(user.id));
    if (path.join("/") === "library")
      return json(
        await hongguoLibrary(
          user.id,
          Object.fromEntries(req.nextUrl.searchParams),
        ),
      );
    if (path[0] === "qr" && path.length === 2) {
      const qr = await db.hongguoQr.findFirst({
        where: { id: identifier.parse(path[1]), userId: user.id },
        select: {
          id: true,
          status: true,
          image: true,
          error: true,
          expiresAt: true,
        },
      });
      if (!qr) return json({ error: "未找到扫码操作" }, 404);
      return json(
        qr.expiresAt < new Date() &&
          !["BOUND", "CANCELLED", "FAILED"].includes(qr.status)
          ? { ...qr, status: "EXPIRED", image: "" }
          : qr,
      );
    }
    if (path[0] === "jobs" && path.length === 2) {
      const job = await db.hongguoJob.findFirst({
        where: { id: identifier.parse(path[1]), binding: { userId: user.id } },
        select: {
          id: true,
          kind: true,
          category: true,
          status: true,
          pages: true,
          error: true,
          unresolved: true,
          items: {
            select: {
              id: true,
              title: true,
              status: true,
              seasonId: true,
              error: true,
            },
          },
        },
      });
      return job ? json(job) : json({ error: "未找到任务" }, 404);
    }
    return json({ error: "未找到接口" }, 404);
  } catch (e) {
    return json({ error: safeAccountError(e) }, 400);
  }
}
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  if (
    req.headers.get("origin") !==
    new URL(process.env.APP_URL || "http://localhost:3000").origin
  )
    return json({ error: "来源校验失败" }, 403);
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    return json({ error: "需要 application/json" }, 415);
  const user = await sessionUser(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) return json({ error: "请先登录" }, 401);
  try {
    const raw = await req.text();
    if (raw.length > 16000) return json({ error: "请求过大" }, 413);
    const data = z.record(z.string(), z.unknown()).parse(JSON.parse(raw)),
      path = (await params).path.join("/");
    if (path === "qr/start") return json(await startQr(user.id));
    if (path === "qr/cancel")
      return json(await cancelQr(user.id, identifier.parse(data.id)));
    if (path === "unbind") return json(await unbindHongguo(user.id));
    if (path === "sync") return json(await requestHongguoSync(user.id));
    if (path === "import")
      return json(
        await requestHongguoImport(
          user.id,
          z.array(identifier).min(1).max(50).parse(data.memberIds),
        ),
      );
    if (path === "import/retry")
      return json(
        await retryHongguoImport(user.id, identifier.parse(data.jobId)),
      );
    return json({ error: "未找到接口" }, 404);
  } catch (e) {
    return json(
      { error: e instanceof z.ZodError ? "请求字段无效" : safeAccountError(e) },
      e instanceof AccountError && e.kind === "RATE" ? 429 : 400,
    );
  }
}
