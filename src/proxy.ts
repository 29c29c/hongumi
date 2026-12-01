import { NextRequest, NextResponse } from "next/server";
import { db } from "./lib/db";
import { sessionUser, SESSION_COOKIE } from "./lib/auth";
import { evaluationsHidden } from "./lib/evaluation-privacy";
import { visibleCollection } from "./lib/queries";
import { visibleNovelCollection } from "./lib/novels";

// Check before the root loading boundary can start a streamed 200 response.
export async function proxy(request: NextRequest) {
  const id = request.nextUrl.pathname.split("/")[2];
  const novel = request.nextUrl.pathname.startsWith("/novel-review/");
  const [user, review] = await Promise.all([
    sessionUser(request.cookies.get(SESSION_COOKIE)?.value),
    novel
      ? db.novelReview.findUnique({
          where: { id },
          select: { userId: true, novelId: true },
        })
      : db.review.findUnique({
          where: { id },
          select: { userId: true, seasonId: true },
        }),
  ]);
  if (
    !review ||
    (await evaluationsHidden(review.userId, user?.id)) ||
    !(await ("novelId" in review
      ? visibleNovelCollection(review.userId, review.novelId, user?.id)
      : visibleCollection(review.userId, review.seasonId, user?.id)))
  )
    return NextResponse.rewrite(new URL("/404", request.url), {
      status: 404,
      headers: { "Cache-Control": "private, no-store" },
    });
  return NextResponse.next();
}
export const config = { matcher: ["/novel-review/:id", "/review/:id"] };
