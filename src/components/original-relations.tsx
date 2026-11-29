import { db } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { Section } from "./ui";
import { NovelRow } from "./novel-ui";
import { Form, Hidden } from "./form";

export default async function OriginalRelations({
  seasonIds,
  editable = false,
}: {
  seasonIds: string[];
  editable?: boolean;
}) {
  const [user, relations] = await Promise.all([
    currentUser(),
    db.adaptation.findMany({
      where: { seasonId: { in: seasonIds }, rejected: false },
      include: { novel: true },
    }),
  ]);
  const novels = [
    ...new Map(relations.map((r) => [r.novelId, r.novel])).values(),
  ];
  return (
    <Section title="原作小说">
      {novels.length ? (
        novels.map((n) => <NovelRow key={n.id} novel={n} />)
      ) : (
        <p className="muted">暂无已确认的原作。官方关系将在后台补查。</p>
      )}
      {editable && seasonIds.length === 1 && user?.role === "ADMIN" ? (
        <details>
          <summary>补充／纠正原作关联</summary>
          <Form command="admin.novel.link">
            <Hidden name="seasonId" value={seasonIds[0]} />
            <label>
              原作小说官网链接或 ID
              <input
                name="text"
                maxLength={4000}
                required
                placeholder="https://fanqienovel.com/page/…"
              />
            </label>
            <button>确认关联</button>
          </Form>
          {relations.map((r) => (
            <Form
              key={r.id}
              command="admin.novel.unlink"
              confirm="移除此关联并阻止自动恢复？"
            >
              <Hidden name="id" value={r.id} />
              <button className="text-button">
                移除《{r.novel.title}》关联
              </button>
            </Form>
          ))}
        </details>
      ) : null}
    </Section>
  );
}
