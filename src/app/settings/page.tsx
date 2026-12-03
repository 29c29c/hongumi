import Link from "next/link";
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
        <Section title="红果账号与片单"><p>扫码绑定红果账号，同步收藏、预约和爱心，并挑选短剧收录到本站。</p><Link href="/hongguo">管理红果账号与片单 →</Link></Section>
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
        <Section title="评价隐私">
          <Form command="settings.evaluation-privacy">
            <label className="check">
              <input
                type="checkbox"
                name="privateEvaluations"
                defaultChecked={u.privateEvaluations}
              />
              将我的所有评价设为私密
            </label>
            <p className="muted">
              开启后，短剧和小说的评分、短评、长评及分集／章节吐槽仅自己可见，也不参与公开评分统计。之后新写的评价同样生效。
            </p>
            <p className="muted">
              保留每条收藏原来的公开／私密设置；关闭后恢复原样，不会把原本私密的内容公开。收藏状态和进度仍按原设置展示。
            </p>
            <button className="primary">保存评价隐私设置</button>
          </Form>
        </Section>
        <Section title="自动订阅系列">
          <Form command="settings.auto-subscribe">
            <label className="check">
              <input
                type="checkbox"
                name="autoSubscribeSeries"
                defaultChecked={u.autoSubscribeSeries}
              />
              收藏短剧时自动订阅所属系列
            </label>
            <p className="muted">
              开启后补齐已有短剧收藏的系列订阅，包含所有收藏状态和私密收藏；新增收藏也会自动订阅。已有季度基线在后台建立，不补发历史提醒。
            </p>
            <p className="muted">
              关闭后保留已有订阅，可在系列页单独取消；修改已有收藏不会重新添加手动取消的订阅。
            </p>
            <button className="primary">保存自动订阅设置</button>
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
