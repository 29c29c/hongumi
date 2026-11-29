-- CreateTable
CREATE TABLE "Novel" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "author" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "cover" TEXT NOT NULL DEFAULT '',
    "wordCount" INTEGER NOT NULL DEFAULT 0,
    "chapterCount" INTEGER NOT NULL DEFAULT 0,
    "sourceStatus" TEXT NOT NULL DEFAULT '',
    "latestChapter" TEXT NOT NULL DEFAULT '',
    "syncedAt" TIMESTAMP(3),
    "syncError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Novel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NovelChapter" (
    "id" TEXT NOT NULL,
    "novelId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "volume" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "NovelChapter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NovelCollection" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "novelId" TEXT NOT NULL,
    "status" "WatchStatus" NOT NULL DEFAULT 'DOING',
    "private" BOOLEAN NOT NULL DEFAULT false,
    "rating" INTEGER,
    "comment" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NovelCollection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NovelProgress" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "chapterId" TEXT NOT NULL,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "comment" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NovelProgress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NovelReview" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "novelId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NovelReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Adaptation" (
    "id" TEXT NOT NULL,
    "novelId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "seasonId" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'official-detail',
    "rejected" BOOLEAN NOT NULL DEFAULT false,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Adaptation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CatalogJob" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "novelId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CatalogJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Novel_sourceId_key" ON "Novel"("sourceId");

-- CreateIndex
CREATE INDEX "NovelChapter_novelId_number_idx" ON "NovelChapter"("novelId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "NovelChapter_novelId_sourceId_key" ON "NovelChapter"("novelId", "sourceId");

-- CreateIndex
CREATE INDEX "NovelCollection_userId_status_idx" ON "NovelCollection"("userId", "status");

-- CreateIndex
CREATE INDEX "NovelCollection_novelId_private_idx" ON "NovelCollection"("novelId", "private");

-- CreateIndex
CREATE UNIQUE INDEX "NovelCollection_userId_novelId_key" ON "NovelCollection"("userId", "novelId");

-- CreateIndex
CREATE UNIQUE INDEX "NovelProgress_userId_chapterId_key" ON "NovelProgress"("userId", "chapterId");

-- CreateIndex
CREATE UNIQUE INDEX "NovelReview_userId_novelId_key" ON "NovelReview"("userId", "novelId");

-- CreateIndex
CREATE INDEX "Adaptation_seasonId_rejected_idx" ON "Adaptation"("seasonId", "rejected");

-- CreateIndex
CREATE UNIQUE INDEX "Adaptation_novelId_sourceId_key" ON "Adaptation"("novelId", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "CatalogJob_key_key" ON "CatalogJob"("key");

-- CreateIndex
CREATE INDEX "CatalogJob_status_availableAt_idx" ON "CatalogJob"("status", "availableAt");

-- AddForeignKey
ALTER TABLE "NovelChapter" ADD CONSTRAINT "NovelChapter_novelId_fkey" FOREIGN KEY ("novelId") REFERENCES "Novel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NovelCollection" ADD CONSTRAINT "NovelCollection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NovelCollection" ADD CONSTRAINT "NovelCollection_novelId_fkey" FOREIGN KEY ("novelId") REFERENCES "Novel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NovelProgress" ADD CONSTRAINT "NovelProgress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NovelProgress" ADD CONSTRAINT "NovelProgress_chapterId_fkey" FOREIGN KEY ("chapterId") REFERENCES "NovelChapter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NovelReview" ADD CONSTRAINT "NovelReview_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NovelReview" ADD CONSTRAINT "NovelReview_novelId_fkey" FOREIGN KEY ("novelId") REFERENCES "Novel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Adaptation" ADD CONSTRAINT "Adaptation_novelId_fkey" FOREIGN KEY ("novelId") REFERENCES "Novel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Adaptation" ADD CONSTRAINT "Adaptation_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season"("id") ON DELETE SET NULL ON UPDATE CASCADE;

