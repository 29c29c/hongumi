CREATE TABLE "CoverAsset" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "sourceUrl" TEXT NOT NULL,
  "mime" TEXT NOT NULL DEFAULT '',
  "bytes" BYTEA,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "CoverAsset_sourceUrl_key" ON "CoverAsset"("sourceUrl");
