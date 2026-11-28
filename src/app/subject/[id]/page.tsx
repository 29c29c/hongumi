import Subject from "@/components/subject";
export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <Subject id={(await params).id} />;
}
