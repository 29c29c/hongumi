import NovelSubject from "@/components/novel-subject";
export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <NovelSubject id={(await params).id} />;
}
