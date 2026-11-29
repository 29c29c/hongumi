import Link from "next/link";
import { Form, Hidden } from "@/components/form";
export default async function Account({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; token?: string; password?: string }>;
}) {
  const {
    mode = "login",
    token = "",
    password: passwordState,
  } = await searchParams;
  const titles: Record<string, string> = {
    login: "登录",
    register: "邀请注册",
    "request-reset": "找回密码",
    "request-verify": "重新发送验证邮件",
    verify: "验证邮箱",
    reset: "设置新密码",
  };
  const selected = mode in titles ? mode : "login";
  return (
    <div className="auth-layout">
      <div className="auth-intro">
        <h1>
          每一个看过的故事，
          <br />
          都值得留下一格。
        </h1>
        <p>
          在 Hongumi，记录短剧，保存感受，
          <br />
          不错过喜欢的系列。
        </p>
        <div className="decorative-grid" aria-hidden="true">
          {Array.from({ length: 24 }, (_, i) => (
            <i key={i} className={i < 15 ? "on" : ""} />
          ))}
        </div>
      </div>
      <section className="auth-panel">
        <h2>{titles[selected]}</h2>
        {passwordState === "changed" ? (
          <p role="status" className="success">
            密码已修改，请使用新密码重新登录。
          </p>
        ) : null}
        <p className="muted">
          {selected === "register"
            ? "需要有效邀请码，邮箱验证后即可加入。"
            : "欢迎回到红果追剧计划。"}
        </p>
        <Form command={selected}>
          {selected === "register" ? (
            <>
              <label>
                用户名
                <input
                  name="username"
                  required
                  minLength={2}
                  maxLength={24}
                  autoComplete="username"
                />
              </label>
              <label>
                邀请码
                <input name="invitation" required autoComplete="off" />
              </label>
            </>
          ) : null}
          {!["verify", "reset"].includes(selected) ? (
            <label>
              邮箱
              <input
                type="email"
                name="email"
                required
                autoComplete="email"
                maxLength={254}
              />
            </label>
          ) : (
            <Hidden name="token" value={token} />
          )}
          {["login", "register", "reset"].includes(selected) ? (
            <label>
              密码
              <input
                type="password"
                name="password"
                required
                minLength={selected === "login" ? 1 : 12}
                maxLength={128}
                autoComplete={
                  selected === "login" ? "current-password" : "new-password"
                }
              />
            </label>
          ) : null}
          <button className="primary full-width">{titles[selected]}</button>
        </Form>
        <div className="auth-links">
          <Link href="/account">登录</Link>
          <Link href="/account?mode=register">邀请注册</Link>
          <Link href="/account?mode=request-reset">忘记密码</Link>
          <Link href="/account?mode=request-verify">重发验证邮件</Link>
        </div>
      </section>
    </div>
  );
}
