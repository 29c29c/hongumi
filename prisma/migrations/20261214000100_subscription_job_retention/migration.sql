ALTER TABLE "QuarterControl" ADD COLUMN "jobMaintenanceAt" TIMESTAMP(3);
CREATE INDEX "JobRun_finishedAt_idx" ON "JobRun"("finishedAt");
-- Expression/partial indexes are maintained here; Prisma cannot express them.
CREATE INDEX "JobRun_open_subscription_series_idx" ON "JobRun" ((regexp_replace(key, '^.*:', '')))
WHERE "finishedAt" IS NULL AND key LIKE 'seasons:%';
CREATE INDEX "JobRun_open_available_idx" ON "JobRun"("availableAt", "startedAt") WHERE "finishedAt" IS NULL;
