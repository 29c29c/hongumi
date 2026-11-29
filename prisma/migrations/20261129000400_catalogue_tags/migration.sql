ALTER TABLE "Season" ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Novel" ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Backfill source labels retained in existing Hongguo metadata.
UPDATE "Season" s SET tags = ARRAY(
  SELECT DISTINCT normalize(btrim(item #>> '{}'), NFKC) AS label
  FROM jsonb_array_elements(
    CASE jsonb_typeof(s.metadata->'category')
      WHEN 'array' THEN s.metadata->'category'
      WHEN 'string' THEN jsonb_build_array(s.metadata->'category') ELSE '[]'::jsonb END
    || CASE jsonb_typeof(s.metadata->'tags')
      WHEN 'array' THEN s.metadata->'tags'
      WHEN 'string' THEN jsonb_build_array(s.metadata->'tags') ELSE '[]'::jsonb END
  ) item
  WHERE jsonb_typeof(item) = 'string'
    AND char_length(btrim(item #>> '{}')) BETWEEN 1 AND 60
    AND btrim(item #>> '{}') !~ '^[0-9]+$'
    AND btrim(item #>> '{}') !~ '[<>[:cntrl:]]'
    AND btrim(item #>> '{}') !~* '^https?:'
  ORDER BY label LIMIT 30
);
CREATE INDEX "Season_tags_idx" ON "Season" USING GIN (tags);
CREATE INDEX "Novel_tags_idx" ON "Novel" USING GIN (tags);

-- Previously discarded novel labels are fetched using the existing durable
-- metadata queue once. No personal collections or progress are changed.
INSERT INTO "CatalogJob" (id,key,kind,"sourceId","novelId","updatedAt")
SELECT 'tags-backfill-' || id, 'novel:' || "sourceId" || ':' || id || ':tags-v1',
  'novel',"sourceId",id,NOW()
FROM "Novel" WHERE "sourceId" ~ '^[0-9]{6,30}$'
ON CONFLICT (key) DO NOTHING;
