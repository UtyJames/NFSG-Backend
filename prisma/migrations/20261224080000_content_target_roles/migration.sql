-- Target audience roles for News & Opportunities (FARMER, WARD_AGENT, LGA_COORDINATOR, ALL)
ALTER TABLE "mobile_announcements"
  ADD COLUMN IF NOT EXISTS "targetRoles" TEXT[] NOT NULL DEFAULT ARRAY['FARMER']::TEXT[];

ALTER TABLE "mobile_opportunities"
  ADD COLUMN IF NOT EXISTS "targetRoles" TEXT[] NOT NULL DEFAULT ARRAY['FARMER']::TEXT[];
