ALTER TABLE "User" ADD COLUMN "autoSubscribeSeries" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Subscription" ADD COLUMN "baselineReady" BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX "Subscription_seriesId_baselineReady_idx" ON "Subscription"("seriesId", "baselineReady");
