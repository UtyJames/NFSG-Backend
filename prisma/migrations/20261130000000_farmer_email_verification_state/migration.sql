ALTER TABLE "farmers"
  ADD COLUMN IF NOT EXISTS "emailVerifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "pendingEmail" TEXT;

CREATE INDEX IF NOT EXISTS "farmers_email_idx" ON "farmers"("email");

ALTER TABLE "mobile_otp_challenges"
  ADD COLUMN IF NOT EXISTS "targetFarmerId" TEXT;
