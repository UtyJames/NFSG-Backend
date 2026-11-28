ALTER TABLE "mobile_otp_challenges"
  ADD COLUMN IF NOT EXISTS "deliveryProvider" TEXT,
  ADD COLUMN IF NOT EXISTS "deliveryStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "deliveryError" TEXT,
  ADD COLUMN IF NOT EXISTS "deliveryAttemptedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "deliveryCompletedAt" TIMESTAMP(3);
