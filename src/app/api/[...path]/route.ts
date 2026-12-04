import { quarterTaskState } from "@/lib/quarter-control";
import { evaluationsHidden } from "@/lib/evaluation-privacy";
import { searchNovels } from "@/lib/fanqie";
import { novelJobState, visibleNovelCollection } from "@/lib/novels";
import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { sessionUser, SESSION_COOKIE, rateLimit } from "@/lib/auth";
import { execute, publicError } from "@/lib/commands";
import { searchSource } from "@/lib/upstream";
import { visibleCollection } from "@/lib/queries";
function json(data: unknown, init?: ResponseInit) {
  return NextResponse.json(data, {
    ...init,
    headers: { "Cache-Control": "private, no-store", ...init?.headers },
  });
}
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const command = (await params).path.join(".");
  const origin = req.headers.get("origin");
  if (
    !origin ||
    origin !== new URL(process.env.APP_URL || "http://localhost:3000").origin
  )
    return json({ error: "来源校验失败" }, { status: 403 });
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    return json({ error: "需要 application/json" }, { status: 415 });
  const text = await req.text();
  if (text.length > 64000) return json({ error: "请求过大" }, { status: 413 });
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new Error("请求格式错误");
    const token = req.cookies.get(SESSION_COOKIE)?.value,
      user = await sessionUser(token);
    if (
      !user &&
      ![
        "login",
        "register",
        "request-reset",
        "request-verify",
        "verify",
        "reset",
      ].includes(command)
    )
      return json({ error: "请先登录" }, { status: 401 });
    if (command.startsWith("admin.") && user?.role !== "ADMIN")
      return json({ error: "需要管理员权限" }, { status: 403 });
    const result = await execute(command, data, user, token);
    const res = json({
      message: result.message,
      redirect: result.redirect,
      invitation: result.invitation,
    });
    if (result.session)
      res.cookies.set(SESSION_COOKIE, result.session.token, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.APP_URL?.startsWith("https:") === true,
        path: "/",
        expires: result.session.expiresAt,
      });
    if (result.logout) res.cookies.delete(SESSION_COOKIE);
    revalidatePath("/", "layout");
    return res;
  } catch (e) {
    return json({ error: publicError(e) }, { status: 400 });
  }
}
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const path = (await params).path;
  const user = await sessionUser(req.cookies.get(SESSION_COOKIE)?.value);
  try {
    if (path.join(".") === "admin.quarter.status") {
      if (user?.role !== "ADMIN") return json({ error: "需要管理员权限" }, { status: 403 });
      return json(await quarterTaskState());
    }
    if (path[0] === "health") {
      await db.$queryRaw`SELECT 1`;
      return json({ ok: true });
    }
    if (path[0] === "novels") {
      if (path[1] === "search") {
        const q=req.nextUrl.searchParams.get("q")?.trim().slice(0,120);
        if(!q)throw new Error("需要关键词");
        await rateLimit(`fanqie-search:${user?.id||"public"}`,60,60);
        return json(await searchNovels(q,Math.max(0,Math.min(10000,Number(req.nextUrl.searchParams.get("offset"))||0))));
      }
      if(path[1]) {
        const novel=await db.novel.findUnique({where:{id:path[1]}});
        if(!novel)return json({error:"未找到"},{status:404});
        if(path[2]==="sync")return json((await novelJobState(novel.id)).map(j=>({status:j.status.startsWith("RUNNING:")?"RUNNING":j.status,count:j._count._all})));
        if(path[2]==="collection") {
          if(!user)return json({error:"请先登录"},{status:401});
          const collection=await visibleNovelCollection(user.id,novel.id,user.id);
          const progress=await db.novelProgress.findMany({where:{userId:user.id,chapter:{novelId:novel.id}},select:{chapterId:true,read:true,comment:true}});
          return json({collection,progress});
        }
        const page=Math.max(1,Math.min(10000,Number(req.nextUrl.searchParams.get("page"))||1));
        const chapters=await db.novelChapter.findMany({where:{novelId:novel.id},orderBy:[{number:"asc"},{id:"asc"}],take:100,skip:(Math.floor(page)-1)*100});
        const relations=await db.adaptation.findMany({where:{novelId:novel.id,rejected:false},include:{season:true}});
        return json({novel,chapters,relations,page});
      }
    }
    if (path[0] === "search") {
      const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 120);
      if (!q) throw new Error("需要关键词");
      await rateLimit(`search:${user?.id || "public"}`, user ? 60 : 120, 60);
      return json(
        await searchSource(
          q,
          Math.max(
            0,
            Math.min(
              10000,
              Number(req.nextUrl.searchParams.get("offset")) || 0,
            ),
          ),
          req.nextUrl.searchParams.get("source") || undefined,
        ),
      );
    }
    if (path[0] === "collections" && path[1] && path[2]) {
      const collection = await visibleCollection(path[1], path[2], user?.id);
      if (!collection) return json({ error: "未找到" }, { status: 404 });
      const progress = await db.progress.findMany({
        where: { userId: path[1], episode: { seasonId: path[2] } },
        select: { episodeId: true, watched: true, comment: true },
      });
      const hidden = await evaluationsHidden(path[1], user?.id);
      return json({
        collection,
        progress: hidden
          ? progress.map((p) => ({ ...p, comment: "" }))
          : progress,
      });
    }
    if (path[0] === "notifications") {
      if (!user) return json({ error: "请先登录" }, { status: 401 });
      return json(
        await db.notification.findMany({
          where: { userId: user.id },
          orderBy: { createdAt: "desc" },
          take: 100,
        }),
      );
    }
    return json({ error: "未找到" }, { status: 404 });
  } catch (e) {
    return json({ error: publicError(e) }, { status: 503 });
  }
}
