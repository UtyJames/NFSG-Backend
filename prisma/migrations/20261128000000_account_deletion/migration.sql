-- Account deletion support
-- Adds a DELETED state and a deletedAt timestamp. Written idempotently because
-- the repository's migration history has pre-existing drift (shadow DB errors).

DO $$
BEGIN
  ALTER TYPE "MobileAccountStatus" ADD VALUE IF NOT EXISTS 'DELETED';
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "mobile_accounts"
  ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
