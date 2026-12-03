import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, sessionUser, rateLimit } from "@/lib/auth";
import { downloadCollections } from "@/lib/download-collections";
import { db } from "@/lib/db";

export async function GET(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const json = (data: unknown, status = 200) => NextResponse.json(data, {
    status, headers: { "Cache-Control": "private, no-store", Vary: "Cookie" },
  });
  const user = await sessionUser(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) return json({ error: "请先登录" }, 401);
  const path = (await params).path.join("/");
  if (path === "me") return json({ id: user.id, username: user.username });
  if (path === "episodes") {
    const seasonId = req.nextUrl.searchParams.get("seasonId");
    if (!seasonId || seasonId.length > 160) return json({ error: "需要本站季度 ID" }, 400);
    const collection = await db.collection.findUnique({
      where: { userId_seasonId: { userId: user.id, seasonId } },
      select: { season: { select: { sourceId: true, episodeCount: true,
        episodes: { orderBy: { number: "asc" }, select: { sourceId: true, number: true } } } } },
    });
    if (!collection) return json({ error: "该作品不在本人收藏中" }, 404);
    const { season } = collection;
    return json({ sourceId: season.sourceId, episodeCount: season.episodeCount,
      episodes: season.episodes.map(ep => ({ vid: ep.sourceId, number: ep.number })) });
  }
  if (path !== "collections") return json({ error: "未找到" }, 404);
  try {
    await rateLimit(`download-list:${user.id}`, 240, 60);
    return json(await downloadCollections(user.id, req.nextUrl.searchParams));
  } catch {
    return json({ error: "收藏读取失败，请检查游标或稍后重试" }, 400);
  }
}
