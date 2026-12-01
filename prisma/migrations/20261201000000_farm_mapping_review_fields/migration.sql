ALTER TABLE "mobile_farms"
  ADD COLUMN IF NOT EXISTS "mappedByAgentId" TEXT,
  ADD COLUMN IF NOT EXISTS "photos" JSONB;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'mobile_farms_mappedByAgentId_fkey'
  ) THEN
    ALTER TABLE "mobile_farms"
      ADD CONSTRAINT "mobile_farms_mappedByAgentId_fkey"
      FOREIGN KEY ("mappedByAgentId") REFERENCES "ward_agents"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "mobile_farm_measurements"
  ADD COLUMN IF NOT EXISTS "wardAgentId" TEXT,
  ADD COLUMN IF NOT EXISTS "photos" JSONB,
  ADD COLUMN IF NOT EXISTS "reviewStatus" TEXT NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "reviewedByRole" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedById" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedByName" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewNote" TEXT;
