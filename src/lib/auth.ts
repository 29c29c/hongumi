import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { db, type Tx } from "./db";
const scrypt = promisify(scryptCallback);
export const SESSION_COOKIE = "hongumi_session";
export const hash = (v: string) => createHash("sha256").update(v).digest("hex");
export const secret = () => randomBytes(32).toString("hex");
export async function passwordHash(password: string) {
  const salt = randomBytes(16).toString("hex");
  const key = (await scrypt(password, salt, 64)) as Buffer;
  return `${salt}:${key.toString("hex")}`;
}
export async function checkPassword(password: string, encoded: string) {
  const [salt, stored] = encoded.split(":");
  if (!salt || !stored) return false;
  const key = (await scrypt(password, salt, 64)) as Buffer;
  const expected = Buffer.from(stored, "hex");
  return key.length === expected.length && timingSafeEqual(key, expected);
}
export async function sessionUser(token?: string) {
  if (!token || token.length > 256) return null;
  const session = await db.session.findUnique({
    where: { hash: hash(token) },
    include: { user: true },
  });
  return session && session.expiresAt > new Date() ? session.user : null;
}
export async function currentUser() {
  return sessionUser((await cookies()).get(SESSION_COOKIE)?.value);
}
export async function newSession(userId: string) {
  const token = secret();
  const expiresAt = new Date(Date.now() + 30 * 86400_000);
  await db.session.create({ data: { hash: hash(token), userId, expiresAt } });
  return { token, expiresAt };
}
export async function rateLimit(key: string, limit: number, seconds = 900) {
  const bucket = Math.floor(Date.now() / (seconds * 1000));
  const row = await db.rateLimit.upsert({
    where: { key: `${key}:${bucket}` },
    create: {
      key: `${key}:${bucket}`,
      expiresAt: new Date(Date.now() + seconds * 1000),
    },
    update: { count: { increment: 1 } },
  });
  if (row.count > limit) throw new Error("操作过于频繁，请稍后再试");
}
export async function queueAuthMail(
  tx: Tx,
  user: { id: string; email: string },
  purpose: "verify" | "reset",
) {
  const token = secret();
  await tx.authToken.create({
    data: {
      hash: hash(token),
      userId: user.id,
      purpose,
      expiresAt: new Date(
        Date.now() + (purpose === "verify" ? 24 : 1) * 3600_000,
      ),
    },
  });
  const url = new URL(
    "/account",
    process.env.APP_URL || "http://localhost:3000",
  );
  url.searchParams.set("mode", purpose);
  url.searchParams.set("token", token);
  await tx.mailJob.create({
    data: {
      dedupeKey: `${purpose}:${hash(token)}`,
      to: user.email,
      subject:
        purpose === "verify" ? "验证你的 Hongumi 邮箱" : "重设 Hongumi 密码",
      text: `请打开以下链接${purpose === "verify" ? "验证邮箱（24 小时有效）" : "重设密码（1 小时有效）"}：\n${url}\n如果不是你的操作，请忽略此邮件。`,
    },
  });
}
