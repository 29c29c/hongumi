ALTER TABLE "CatalogJob" ADD COLUMN "phase" TEXT NOT NULL DEFAULT '';
ALTER TABLE "JobRun" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'PENDING', ADD COLUMN "lockedUntil" TIMESTAMP(3), ADD COLUMN "phase" TEXT NOT NULL DEFAULT '';
CREATE TABLE "QuarterControl" ("id" TEXT PRIMARY KEY DEFAULT 'global', "paused" BOOLEAN NOT NULL DEFAULT true, "heartbeatAt" TIMESTAMP(3), "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
INSERT INTO "QuarterControl" ("id") VALUES ('global');
CREATE TABLE "QuarterRepair" ("id" TEXT PRIMARY KEY, "fingerprint" TEXT NOT NULL, "level" TEXT NOT NULL, "reason" TEXT NOT NULL, "seriesIds" TEXT[] NOT NULL, "targetId" TEXT NOT NULL, "evidence" JSONB NOT NULL, "status" TEXT NOT NULL DEFAULT 'PENDING', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX "QuarterRepair_fingerprint_key" ON "QuarterRepair"("fingerprint");
CREATE INDEX "QuarterRepair_status_level_idx" ON "QuarterRepair"("status", "level");
CREATE TABLE "QuarterRepairLog" ("id" TEXT PRIMARY KEY, "repairId" TEXT NOT NULL, "actorId" TEXT NOT NULL, "before" JSONB NOT NULL, "after" JSONB NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "undoneAt" TIMESTAMP(3), "undoneBy" TEXT);
CREATE INDEX "QuarterRepairLog_createdAt_idx" ON "QuarterRepairLog"("createdAt");
