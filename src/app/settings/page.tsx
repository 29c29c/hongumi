import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { Form } from "@/components/form";
import { Section } from "@/components/ui";
export default async function Settings() {
  const u = await currentUser();
  if (!u) redirect("/account");
  return (
    <>
      <div className="page-heading">
        <h1>账户设置</h1>
      </div>
      <div className="narrow">
        <Section title="邮件通知">
          <p>{u.email}</p>
          <Form command="settings">
            <label className="check">
              <input
                type="checkbox"
                name="emailNotifications"
                defaultChecked={u.emailNotifications}
              />
              发现订阅系列的新季度时，给我发送邮件
            </label>
            <button className="primary">保存设置</button>
          </Form>
        </Section>
        <Section title="账户">
          <p>当前用户：{u.username}</p>
          <Form command="logout">
            <button>退出登录</button>
          </Form>
        </Section>
      </div>
    </>
  );
}
