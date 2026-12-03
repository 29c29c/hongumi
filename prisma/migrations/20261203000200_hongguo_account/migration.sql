-- CreateTable
CREATE TABLE "HongguoBinding" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "uid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "credentials" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "lastRequestedAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),

    CONSTRAINT "HongguoBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HongguoQr" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CREATING',
    "context" TEXT NOT NULL DEFAULT '',
    "image" TEXT NOT NULL DEFAULT '',
    "error" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
    "lockedUntil" TIMESTAMP(3),
    "lease" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),

    CONSTRAINT "HongguoQr_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HongguoMember" (
    "id" TEXT NOT NULL,
    "bindingId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "cover" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "episodeCount" INTEGER NOT NULL DEFAULT 0,
    "online" BOOLEAN NOT NULL DEFAULT true,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),

    CONSTRAINT "HongguoMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HongguoJob" (
    "id" TEXT NOT NULL,
    "bindingId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "cursor" TEXT NOT NULL DEFAULT '0',
    "phase" INTEGER NOT NULL DEFAULT 0,
    "staged" JSONB NOT NULL DEFAULT '[]',
    "seen" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "partial" BOOLEAN NOT NULL DEFAULT false,
    "unresolved" INTEGER NOT NULL DEFAULT 0,
    "pages" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
    "lockedUntil" TIMESTAMP(3),
    "lease" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HongguoJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HongguoImportItem" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "seasonId" TEXT,
    "error" TEXT,

    CONSTRAINT "HongguoImportItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HongguoGate" (
    "key" TEXT NOT NULL,
    "nextAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
    "lockedUntil" TIMESTAMP(3),
    "lease" TEXT,

    CONSTRAINT "HongguoGate_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "HongguoBinding_userId_key" ON "HongguoBinding"("userId");

-- CreateIndex
CREATE INDEX "HongguoQr_status_availableAt_idx" ON "HongguoQr"("status", "availableAt");

-- CreateIndex
CREATE INDEX "HongguoMember_bindingId_sourceId_idx" ON "HongguoMember"("bindingId", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "HongguoMember_bindingId_category_sourceId_key" ON "HongguoMember"("bindingId", "category", "sourceId");

-- CreateIndex
CREATE INDEX "HongguoJob_status_availableAt_idx" ON "HongguoJob"("status", "availableAt");

-- CreateIndex
CREATE INDEX "HongguoJob_bindingId_kind_category_createdAt_idx" ON "HongguoJob"("bindingId", "kind", "category", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "HongguoImportItem_jobId_sourceId_key" ON "HongguoImportItem"("jobId", "sourceId");

-- AddForeignKey
ALTER TABLE "HongguoBinding" ADD CONSTRAINT "HongguoBinding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HongguoQr" ADD CONSTRAINT "HongguoQr_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HongguoMember" ADD CONSTRAINT "HongguoMember_bindingId_fkey" FOREIGN KEY ("bindingId") REFERENCES "HongguoBinding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HongguoJob" ADD CONSTRAINT "HongguoJob_bindingId_fkey" FOREIGN KEY ("bindingId") REFERENCES "HongguoBinding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HongguoImportItem" ADD CONSTRAINT "HongguoImportItem_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "HongguoJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

