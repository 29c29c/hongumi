import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import HongguoLibrary from "@/components/hongguo-library";
import { featureEnabled } from "@/lib/hongguo-account-rules";
export default async function HongguoPage() {
  if (!(await currentUser())) redirect("/account");
  return (
    <>
      <div className="page-heading">
        <h1>红果片单</h1>
      </div>
      <p className="muted">
        同步你的红果收藏、预约和爱心，挑选短剧收录到 Hongumi。片单仅自己可见。
      </p>
      <HongguoLibrary enabled={featureEnabled()} />
    </>
  );
}
