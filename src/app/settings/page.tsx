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
        <Section title="个人说明">
          <Form command="profile.bio">
            <label>
              自我介绍
              <textarea
                aria-label="自我介绍"
                name="bio"
                maxLength={5000}
                rows={6}
                defaultValue={u.bio}
              />
            </label>
            <p className="muted">显示在个人主页最上方，所有访客可见。</p>
            <button className="primary">保存个人说明</button>
          </Form>
        </Section>
        <Section title="修改密码">
          <Form command="password.change">
            <label>
              当前密码
              <input
                name="currentPassword"
                type="password"
                autoComplete="current-password"
                required
                maxLength={128}
              />
            </label>
            <label>
              新密码
              <input
                name="newPassword"
                type="password"
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
              />
            </label>
            <label>
              确认新密码
              <input
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
              />
            </label>
            <p className="muted">
              修改成功后将退出所有设备，请使用新密码重新登录。
            </p>
            <button className="primary">修改密码并重新登录</button>
          </Form>
        </Section>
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
