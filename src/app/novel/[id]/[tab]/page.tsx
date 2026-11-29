import NovelSubject from "@/components/novel-subject";
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; tab: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const [p, q] = await Promise.all([params, searchParams]);
  return <NovelSubject id={p.id} tab={p.tab} page={Number(q.page) || 1} />;
}
