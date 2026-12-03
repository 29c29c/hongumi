ALTER TABLE "Collection" ADD COLUMN "collectedAt" TIMESTAMP(3),
  ADD COLUMN "collectedAtSource" TEXT NOT NULL DEFAULT 'created';

-- Historical activity is evidence of a collection action, not proof of the first
-- collection: events may predate removal/recreation or be absent for implicit collections.
UPDATE "Collection" AS c SET
  "collectedAt" = COALESCE((SELECT MIN(t."createdAt") FROM "TimelineEvent" t
    WHERE t."userId" = c."userId" AND t."seasonId" = c."seasonId" AND t.kind = 'COLLECTION'), c."updatedAt"),
  "collectedAtSource" = CASE WHEN EXISTS (SELECT 1 FROM "TimelineEvent" t
    WHERE t."userId" = c."userId" AND t."seasonId" = c."seasonId" AND t.kind = 'COLLECTION')
    THEN 'activity-backfill' ELSE 'updated-backfill' END;

ALTER TABLE "Collection" ALTER COLUMN "collectedAt" SET NOT NULL,
  ALTER COLUMN "collectedAt" SET DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX "Collection_userId_collectedAt_id_idx" ON "Collection"("userId", "collectedAt", "id");
