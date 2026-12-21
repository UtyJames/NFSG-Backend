-- Content Studio: Rich Blocks, Media, Provider Logos, Links, Drafts & Automated Farmer Reminders
-- Idempotent additive migration for mobile_opportunities and mobile_announcements

ALTER TABLE "mobile_announcements"
  ADD COLUMN IF NOT EXISTS "sourceName" TEXT,
  ADD COLUMN IF NOT EXISTS "sourceLogoUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "contentBlocks" JSONB,
  ADD COLUMN IF NOT EXISTS "media" JSONB,
  ADD COLUMN IF NOT EXISTS "links" JSONB,
  ADD COLUMN IF NOT EXISTS "notifyFarmers" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "reminderFrequency" TEXT NOT NULL DEFAULT 'NONE',
  ADD COLUMN IF NOT EXISTS "reminderIntervalHours" INTEGER,
  ADD COLUMN IF NOT EXISTS "reminderMessage" TEXT,
  ADD COLUMN IF NOT EXISTS "lastRemindedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "nextReminderAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reminderCount" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "mobile_opportunities"
  ADD COLUMN IF NOT EXISTS "providerLogoUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "coverImageUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "contentBlocks" JSONB,
  ADD COLUMN IF NOT EXISTS "media" JSONB,
  ADD COLUMN IF NOT EXISTS "links" JSONB,
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
  ADD COLUMN IF NOT EXISTS "publishedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "authorId" TEXT,
  ADD COLUMN IF NOT EXISTS "notifyFarmers" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "reminderFrequency" TEXT NOT NULL DEFAULT 'NONE',
  ADD COLUMN IF NOT EXISTS "reminderIntervalHours" INTEGER,
  ADD COLUMN IF NOT EXISTS "reminderMessage" TEXT,
  ADD COLUMN IF NOT EXISTS "lastRemindedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "nextReminderAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reminderCount" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "mobile_announcements_nextReminderAt_idx" ON "mobile_announcements"("nextReminderAt");
CREATE INDEX IF NOT EXISTS "mobile_opportunities_status_isActive_deadline_idx" ON "mobile_opportunities"("status", "isActive", "deadline");
CREATE INDEX IF NOT EXISTS "mobile_opportunities_nextReminderAt_idx" ON "mobile_opportunities"("nextReminderAt");
