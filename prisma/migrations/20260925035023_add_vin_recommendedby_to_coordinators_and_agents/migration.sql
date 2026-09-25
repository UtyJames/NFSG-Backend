-- AlterTable: add vin and recommendedBy to lga_coordinators
ALTER TABLE "lga_coordinators" ADD COLUMN IF NOT EXISTS "vin" TEXT;
ALTER TABLE "lga_coordinators" ADD COLUMN IF NOT EXISTS "recommendedBy" TEXT;

-- AlterTable: add vin and recommendedBy to ward_agents
ALTER TABLE "ward_agents" ADD COLUMN IF NOT EXISTS "vin" TEXT;
ALTER TABLE "ward_agents" ADD COLUMN IF NOT EXISTS "recommendedBy" TEXT;
