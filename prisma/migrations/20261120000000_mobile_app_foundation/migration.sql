-- CreateEnum
CREATE TYPE "MobileRole" AS ENUM ('FARMER', 'WARD_AGENT', 'LGA_COORDINATOR', 'SUPPLIER', 'DISTRIBUTOR', 'STAFF', 'SUPER_ADMIN');

-- CreateEnum
CREATE TYPE "MobileAccountStatus" AS ENUM ('ACTIVE', 'PENDING_APPROVAL', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "RecordClaimStatus" AS ENUM ('NONE', 'VERIFIED', 'PENDING_PROOF', 'PENDING_ADMIN');

-- CreateEnum
CREATE TYPE "IdentityStatus" AS ENUM ('NOT_SUBMITTED', 'PENDING', 'VERIFIED', 'FAILED');

-- CreateEnum
CREATE TYPE "FarmStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "MeasurementSource" AS ENUM ('FARMER', 'AGENT', 'ADMIN');

-- CreateEnum
CREATE TYPE "FieldVisitStatus" AS ENUM ('SUBMITTED', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "mobile_accounts" (
    "id" TEXT NOT NULL,
    "phoneNumber" TEXT,
    "email" TEXT NOT NULL,
    "emailVerifiedAt" TIMESTAMP(3),
    "role" "MobileRole" NOT NULL DEFAULT 'FARMER',
    "status" "MobileAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "avatarUrl" TEXT,
    "onboardingCompletedAt" TIMESTAMP(3),
    "farmerId" TEXT,
    "wardAgentId" TEXT,
    "lgaCoordinatorId" TEXT,
    "supplierId" TEXT,
    "distributorId" TEXT,
    "adminUserId" TEXT,
    "claimStatus" "RecordClaimStatus" NOT NULL DEFAULT 'NONE',
    "claimAttempts" INTEGER NOT NULL DEFAULT 0,
    "claimNote" TEXT,
    "ninStatus" "IdentityStatus" NOT NULL DEFAULT 'NOT_SUBMITTED',
    "bvnStatus" "IdentityStatus" NOT NULL DEFAULT 'NOT_SUBMITTED',
    "bvnLast4" TEXT,
    "bvnHash" TEXT,
    "dashboardPrefs" JSONB,
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mobile_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_otp_challenges" (
    "id" TEXT NOT NULL,
    "identifierType" TEXT NOT NULL DEFAULT 'PHONE',
    "identifier" TEXT NOT NULL DEFAULT '',
    "phoneNumber" TEXT,
    "email" TEXT NOT NULL,
    "emailSource" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "sendCount" INTEGER NOT NULL DEFAULT 1,
    "lastSentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consumedAt" TIMESTAMP(3),
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_otp_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_refresh_tokens" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_farms" (
    "id" TEXT NOT NULL,
    "farmerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "commodity" TEXT NOT NULL,
    "state" TEXT,
    "lga" TEXT,
    "ward" TEXT,
    "address" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "declaredAreaHa" DOUBLE PRECISION,
    "measuredAreaHa" DOUBLE PRECISION,
    "verifiedAreaHa" DOUBLE PRECISION,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "status" "FarmStatus" NOT NULL DEFAULT 'DRAFT',
    "reviewNote" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mobile_farms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_farm_measurements" (
    "id" TEXT NOT NULL,
    "farmId" TEXT NOT NULL,
    "source" "MeasurementSource" NOT NULL,
    "accountId" TEXT,
    "method" TEXT NOT NULL DEFAULT 'GPS_WALK',
    "areaSqm" DOUBLE PRECISION NOT NULL,
    "perimeterM" DOUBLE PRECISION NOT NULL,
    "polygon" JSONB NOT NULL,
    "rawTrack" JSONB,
    "avgAccuracyM" DOUBLE PRECISION,
    "pointCount" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "clientId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_farm_measurements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_field_visits" (
    "id" TEXT NOT NULL,
    "farmId" TEXT NOT NULL,
    "farmerId" TEXT NOT NULL,
    "wardAgentId" TEXT NOT NULL,
    "agentAccountId" TEXT NOT NULL,
    "status" "FieldVisitStatus" NOT NULL DEFAULT 'SUBMITTED',
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "accuracyM" DOUBLE PRECISION,
    "cropCondition" TEXT,
    "observations" TEXT,
    "recommendation" TEXT,
    "photos" JSONB,
    "measurementId" TEXT,
    "visitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewNote" TEXT,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "clientId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_field_visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_announcements" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'NEWS',
    "imageUrl" TEXT,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMP(3),
    "authorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mobile_announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_opportunities" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "eligibility" JSONB,
    "applyUrl" TEXT,
    "deadline" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mobile_opportunities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_commodity_prices" (
    "id" TEXT NOT NULL,
    "commodity" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "state" TEXT,
    "unit" TEXT NOT NULL,
    "priceNgn" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_commodity_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_notifications" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'GENERAL',
    "data" JSONB,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mobile_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mobile_accounts_phoneNumber_key" ON "mobile_accounts"("phoneNumber");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_accounts_farmerId_key" ON "mobile_accounts"("farmerId");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_accounts_wardAgentId_key" ON "mobile_accounts"("wardAgentId");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_accounts_lgaCoordinatorId_key" ON "mobile_accounts"("lgaCoordinatorId");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_accounts_supplierId_key" ON "mobile_accounts"("supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_accounts_distributorId_key" ON "mobile_accounts"("distributorId");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_accounts_adminUserId_key" ON "mobile_accounts"("adminUserId");

-- CreateIndex
CREATE INDEX "mobile_accounts_email_idx" ON "mobile_accounts"("email");

-- CreateIndex
CREATE INDEX "mobile_otp_challenges_identifier_createdAt_idx" ON "mobile_otp_challenges"("identifier", "createdAt");

-- CreateIndex
CREATE INDEX "mobile_otp_challenges_phoneNumber_createdAt_idx" ON "mobile_otp_challenges"("phoneNumber", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_refresh_tokens_tokenHash_key" ON "mobile_refresh_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "mobile_refresh_tokens_accountId_idx" ON "mobile_refresh_tokens"("accountId");

-- CreateIndex
CREATE INDEX "mobile_farms_farmerId_idx" ON "mobile_farms"("farmerId");

-- CreateIndex
CREATE INDEX "mobile_farms_status_idx" ON "mobile_farms"("status");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_farm_measurements_clientId_key" ON "mobile_farm_measurements"("clientId");

-- CreateIndex
CREATE INDEX "mobile_farm_measurements_farmId_idx" ON "mobile_farm_measurements"("farmId");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_field_visits_measurementId_key" ON "mobile_field_visits"("measurementId");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_field_visits_clientId_key" ON "mobile_field_visits"("clientId");

-- CreateIndex
CREATE INDEX "mobile_field_visits_wardAgentId_idx" ON "mobile_field_visits"("wardAgentId");

-- CreateIndex
CREATE INDEX "mobile_field_visits_farmId_idx" ON "mobile_field_visits"("farmId");

-- CreateIndex
CREATE INDEX "mobile_announcements_isPublished_publishedAt_idx" ON "mobile_announcements"("isPublished", "publishedAt");

-- CreateIndex
CREATE INDEX "mobile_commodity_prices_commodity_observedAt_idx" ON "mobile_commodity_prices"("commodity", "observedAt");

-- CreateIndex
CREATE INDEX "mobile_notifications_accountId_createdAt_idx" ON "mobile_notifications"("accountId", "createdAt");

-- AddForeignKey
ALTER TABLE "mobile_accounts" ADD CONSTRAINT "mobile_accounts_farmerId_fkey" FOREIGN KEY ("farmerId") REFERENCES "farmers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_accounts" ADD CONSTRAINT "mobile_accounts_wardAgentId_fkey" FOREIGN KEY ("wardAgentId") REFERENCES "ward_agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_accounts" ADD CONSTRAINT "mobile_accounts_lgaCoordinatorId_fkey" FOREIGN KEY ("lgaCoordinatorId") REFERENCES "lga_coordinators"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_accounts" ADD CONSTRAINT "mobile_accounts_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_accounts" ADD CONSTRAINT "mobile_accounts_distributorId_fkey" FOREIGN KEY ("distributorId") REFERENCES "distributors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_accounts" ADD CONSTRAINT "mobile_accounts_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_refresh_tokens" ADD CONSTRAINT "mobile_refresh_tokens_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "mobile_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_farms" ADD CONSTRAINT "mobile_farms_farmerId_fkey" FOREIGN KEY ("farmerId") REFERENCES "farmers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_farm_measurements" ADD CONSTRAINT "mobile_farm_measurements_farmId_fkey" FOREIGN KEY ("farmId") REFERENCES "mobile_farms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_field_visits" ADD CONSTRAINT "mobile_field_visits_farmId_fkey" FOREIGN KEY ("farmId") REFERENCES "mobile_farms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_field_visits" ADD CONSTRAINT "mobile_field_visits_measurementId_fkey" FOREIGN KEY ("measurementId") REFERENCES "mobile_farm_measurements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_notifications" ADD CONSTRAINT "mobile_notifications_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "mobile_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

