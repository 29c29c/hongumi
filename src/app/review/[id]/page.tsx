import { evaluationsHidden } from "@/lib/evaluation-privacy";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { visibleCollection } from "@/lib/queries";
import { Time } from "@/components/ui";
import { Form, Hidden } from "@/components/form";
export default async function ReviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params,
    u = await currentUser();
  const review = await db.review.findUnique({
    where: { id },
    include: { user: { select: { id: true, username: true } }, season: true },
  });
  if (!review) notFound();
  if ((await evaluationsHidden(review.userId, u?.id)) || !(await visibleCollection(review.userId, review.seasonId, u?.id)))
    notFound();
  return (
    <article className="long-review">
      <p className="breadcrumb">
        <Link href={`/subject/${review.seasonId}/reviews`}>
          {review.season.title} / 评论
        </Link>
      </p>
      <h1>{review.title}</h1>
      <p className="muted">
        <Link href={`/user/${review.user.username}`}>
          {review.user.username}
        </Link>{" "}
        · <Time date={review.updatedAt} />
      </p>
      <div className="prose review-body">{review.body}</div>
      {u?.id === review.userId ? (
        <div className="review-tools">
          <Link className="button" href={`/subject/${review.seasonId}/reviews`}>
            编辑长评
          </Link>
          <Form command="review.remove" confirm="确定删除这篇长评？">
            <Hidden name="seasonId" value={review.seasonId} />
            <button className="danger">删除长评</button>
          </Form>
        </div>
      ) : null}
    </article>
  );
}
