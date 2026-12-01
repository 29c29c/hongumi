import { evaluationsHidden } from "@/lib/evaluation-privacy";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { visibleNovelCollection } from "@/lib/novels";
import { Time } from "@/components/ui";
import { Form, Hidden } from "@/components/form";
export default async function ReviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params,
    u = await currentUser();
  const review = await db.novelReview.findUnique({
    where: { id },
    include: { user: { select: { id: true, username: true } }, novel: true },
  });
  if (!review) notFound();
  if ((await evaluationsHidden(review.userId, u?.id)) || !(await visibleNovelCollection(review.userId, review.novelId, u?.id)))
    notFound();
  return (
    <article className="long-review">
      <p className="breadcrumb">
        <Link href={`/novel/${review.novelId}/reviews`}>
          {review.novel.title} / 评论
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
          <Link className="button" href={`/novel/${review.novelId}/reviews`}>
            编辑长评
          </Link>
          <Form command="novel.review.remove" confirm="确定删除这篇长评？">
            <Hidden name="novelId" value={review.novelId} />
            <button className="danger">删除长评</button>
          </Form>
        </div>
      ) : null}
    </article>
  );
}
