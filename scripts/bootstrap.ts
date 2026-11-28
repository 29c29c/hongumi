import "dotenv/config";
import { db } from "../src/lib/db";
import { hash, passwordHash, secret } from "../src/lib/auth";
const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD;
if (!email || !password || password.length < 12)
  throw new Error(
    "请通过环境变量设置 ADMIN_EMAIL 和至少 12 位的 ADMIN_PASSWORD",
  );
const user = await db.user.upsert({
  where: { email },
  create: {
    email,
    username: process.env.ADMIN_USERNAME || "admin",
    passwordHash: await passwordHash(password),
    role: "ADMIN",
    verifiedAt: new Date(),
  },
  update: { role: "ADMIN" },
});
const invite = secret().slice(0, 24);
await db.invitation.create({
  data: {
    hash: hash(invite),
    maxUses: 5,
    expiresAt: new Date(Date.now() + 7 * 86400_000),
  },
});
console.log(
  `管理员已就绪：${user.username}。邀请码（7 天有效 / 5 次）：${invite}`,
);
await db.$disconnect();
