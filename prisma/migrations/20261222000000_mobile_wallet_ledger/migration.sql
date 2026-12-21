-- Idempotent migration for Mobile Wallet & Input Voucher Ledger
DO $$ BEGIN
  CREATE TYPE "WalletStatus" AS ENUM ('ACTIVE', 'FROZEN', 'PENDING_KYC');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "WalletTxType" AS ENUM ('CREDIT', 'DEBIT', 'INPUT_VOUCHER', 'GRANT_DISBURSEMENT', 'SETTLEMENT', 'WITHDRAWAL');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "WalletTxStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "mobile_wallets" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "walletNumber" TEXT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'NGN',
  "balanceNgn" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "voucherBalanceNgn" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "status" "WalletStatus" NOT NULL DEFAULT 'ACTIVE',
  "bankName" TEXT,
  "accountNumber" TEXT,
  "accountName" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "mobile_wallets_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "mobile_wallets_accountId_key" ON "mobile_wallets"("accountId");
CREATE UNIQUE INDEX IF NOT EXISTS "mobile_wallets_walletNumber_key" ON "mobile_wallets"("walletNumber");
CREATE INDEX IF NOT EXISTS "mobile_wallets_accountId_idx" ON "mobile_wallets"("accountId");

DO $$ BEGIN
  ALTER TABLE "mobile_wallets"
    ADD CONSTRAINT "mobile_wallets_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "mobile_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "mobile_wallet_transactions" (
  "id" TEXT NOT NULL,
  "walletId" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "type" "WalletTxType" NOT NULL,
  "status" "WalletTxStatus" NOT NULL DEFAULT 'COMPLETED',
  "amountNgn" DOUBLE PRECISION NOT NULL,
  "balanceAfterNgn" DOUBLE PRECISION NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "mobile_wallet_transactions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "mobile_wallet_transactions_reference_key" ON "mobile_wallet_transactions"("reference");
CREATE INDEX IF NOT EXISTS "mobile_wallet_transactions_walletId_createdAt_idx" ON "mobile_wallet_transactions"("walletId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "mobile_wallet_transactions_type_idx" ON "mobile_wallet_transactions"("type");

DO $$ BEGIN
  ALTER TABLE "mobile_wallet_transactions"
    ADD CONSTRAINT "mobile_wallet_transactions_walletId_fkey"
    FOREIGN KEY ("walletId") REFERENCES "mobile_wallets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
