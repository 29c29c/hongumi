// Development only: local Postgres plus a filesystem SMTP inbox. Never used by Docker production.
import EmbeddedPostgres from "embedded-postgres";
import { SMTPServer } from "smtp-server";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
mkdirSync(".local/mail", { recursive: true });
if (!existsSync(".env")) {
  const password = randomBytes(24).toString("hex");
  writeFileSync(
    ".env",
    `DATABASE_URL=postgresql://hongumi:${password}@127.0.0.1:55432/hongumi\nAPP_URL=http://localhost:3000\nHONGGUO_URL=http://127.0.0.1:8000\nTEST_DATABASE_URL=postgresql://hongumi:${password}@127.0.0.1:55432/hongumi_test\nSMTP_HOST=127.0.0.1\nSMTP_PORT=11025\nSMTP_SECURE=false\nMAIL_FROM=Hongumi <noreply@localhost>\n`,
    { mode: 0o600 },
  );
  writeFileSync(".local/db-password", password, { mode: 0o600 });
}
const { readFileSync } = await import("node:fs");
const env = readFileSync(".env", "utf8");
const url = new URL(env.match(/^DATABASE_URL=(.+)$/m)[1]);
const pg = new EmbeddedPostgres({
  databaseDir: ".local/postgres",
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  port: Number(url.port),
  persistent: true,
  onLog: () => {},
  onError: (message) => console.error(String(message)),
});
if (!existsSync(".local/postgres/PG_VERSION")) await pg.initialise();
await pg.start();
try {
  await pg.createDatabase(url.pathname.slice(1));
} catch (e) {
  if (!String(e).includes("already exists")) throw e;
}
const smtp = new SMTPServer({
  authOptional: true,
  disabledCommands: ["STARTTLS", "AUTH"],
  onData(stream, session, callback) {
    let text = "";
    stream.on("data", (chunk) => (text += chunk));
    stream.on("end", () => {
      writeFileSync(
        `.local/mail/${Date.now()}-${randomBytes(4).toString("hex")}.eml`,
        text,
        { mode: 0o600 },
      );
      callback();
      console.log(
        "开发邮件已保存至 .local/mail/（仅本机收信，不发送到互联网）",
      );
    });
  },
});
smtp.listen(11025, "127.0.0.1");
console.log("本地 PostgreSQL :55432；开发 SMTP :11025。退出会停止数据库。");
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    smtp.close();
    await pg.stop();
    process.exit(0);
  });
