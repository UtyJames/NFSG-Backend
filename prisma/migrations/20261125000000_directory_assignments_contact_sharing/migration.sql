-- Additive enums & table for role directory, contact sharing, and LGA coordinator -> farmer ward agent assignment
ALTER TYPE "ConversationType" ADD VALUE IF NOT EXISTS 'FARMER_COORDINATOR';
ALTER TYPE "MessageKind" ADD VALUE IF NOT EXISTS 'CONTACT_CARD';

CREATE TABLE IF NOT EXISTS "mobile_farmer_agent_assignments" (
  "id" TEXT NOT NULL,
  "farmerId" TEXT NOT NULL,
  "wardAgentId" TEXT NOT NULL,
  "assignedByAccountId" TEXT NOT NULL,
  "note" TEXT,
  "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "mobile_farmer_agent_assignments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "mobile_farmer_agent_assignments_farmerId_key"
  ON "mobile_farmer_agent_assignments"("farmerId");

CREATE INDEX IF NOT EXISTS "mobile_farmer_agent_assignments_wardAgentId_idx"
  ON "mobile_farmer_agent_assignments"("wardAgentId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'mobile_farmer_agent_assignments_farmerId_fkey'
  ) THEN
    ALTER TABLE "mobile_farmer_agent_assignments"
      ADD CONSTRAINT "mobile_farmer_agent_assignments_farmerId_fkey"
      FOREIGN KEY ("farmerId") REFERENCES "farmers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'mobile_farmer_agent_assignments_wardAgentId_fkey'
  ) THEN
    ALTER TABLE "mobile_farmer_agent_assignments"
      ADD CONSTRAINT "mobile_farmer_agent_assignments_wardAgentId_fkey"
      FOREIGN KEY ("wardAgentId") REFERENCES "ward_agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
