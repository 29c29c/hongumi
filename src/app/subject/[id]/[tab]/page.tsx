import Subject from "@/components/subject";
export default async function Page({
  params,
}: {
  params: Promise<{ id: string; tab: string }>;
}) {
  const { id, tab } = await params;
  return <Subject id={id} tab={tab} />;
}
