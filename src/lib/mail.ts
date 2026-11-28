import nodemailer from "nodemailer";
import { db } from "./db";
export async function deliverMail() {
  if (!process.env.SMTP_HOST) return;
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === "true",
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD }
      : undefined,
    connectionTimeout: 10000,
    socketTimeout: 20000,
  });
  // Hold a Postgres transaction lock across send + commit: concurrent workers cannot claim the same job.
  await db.$transaction(
    async (tx) => {
      const locks = await tx.$queryRaw<
        { locked: boolean }[]
      >`SELECT pg_try_advisory_xact_lock(72419311) AS locked`;
      if (!locks[0]?.locked) return;
      const jobs = await tx.mailJob.findMany({
        where: {
          sentAt: null,
          failedAt: null,
          availableAt: { lte: new Date() },
        },
        take: 10,
        orderBy: { createdAt: "asc" },
      });
      for (const job of jobs) {
        try {
          await transport.sendMail({
            from: process.env.MAIL_FROM || "Hongumi <noreply@localhost>",
            to: job.to,
            subject: job.subject,
            text: job.text,
            messageId: `<${job.id}@hongumi.local>`,
          });
          // Remove auth token links after delivery; tokens themselves are hashed in AuthToken.
          await tx.mailJob.update({
            where: { id: job.id },
            data: {
              sentAt: new Date(),
              attempts: { increment: 1 },
              lastError: null,
              text: job.dedupeKey.startsWith("notification:")
                ? job.text
                : "[认证邮件已投递]",
            },
          });
        } catch (e) {
          const attempts = job.attempts + 1;
          await tx.mailJob.update({
            where: { id: job.id },
            data: {
              attempts,
              lastError: e instanceof Error ? e.message : "邮件投递失败",
              availableAt: new Date(
                Date.now() + Math.min(3600, 60 * 2 ** attempts) * 1000,
              ),
              failedAt: attempts >= 5 ? new Date() : null,
            },
          });
        }
      }
    },
    { timeout: 300000 },
  );
  transport.close();
}
