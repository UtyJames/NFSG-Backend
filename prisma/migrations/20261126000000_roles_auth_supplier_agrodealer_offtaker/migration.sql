-- Extend RegistrationStatus & MobileRole
ALTER TYPE "RegistrationStatus" ADD VALUE IF NOT EXISTS 'INFO_REQUESTED';
ALTER TYPE "MobileRole" ADD VALUE IF NOT EXISTS 'AGRO_DEALER';
ALTER TYPE "MobileRole" ADD VALUE IF NOT EXISTS 'OFF_TAKER';

-- Relax legacy NOT NULL constraints on suppliers so draft/conditional mobile onboarding works
ALTER TABLE "suppliers" ALTER COLUMN "nin" DROP NOT NULL;
ALTER TABLE "suppliers" ALTER COLUMN "rcNumber" DROP NOT NULL;
ALTER TABLE "suppliers" ALTER COLUMN "regulatoryBody" DROP NOT NULL;
ALTER TABLE "suppliers" ALTER COLUMN "regulatoryBodyRegNumber" DROP NOT NULL;
ALTER TABLE "suppliers" ALTER COLUMN "taxNumber" DROP NOT NULL;
ALTER TABLE "suppliers" ALTER COLUMN "address" DROP NOT NULL;

ALTER TABLE "suppliers"
  ADD COLUMN IF NOT EXISTS "supplierType" TEXT,
  ADD COLUMN IF NOT EXISTS "state" TEXT,
  ADD COLUMN IF NOT EXISTS "lga" TEXT,
  ADD COLUMN IF NOT EXISTS "description" TEXT,
  ADD COLUMN IF NOT EXISTS "logoUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "isDraft" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3);

-- Extend mobile_otp_challenges
ALTER TABLE "mobile_otp_challenges"
  ADD COLUMN IF NOT EXISTS "purpose" TEXT NOT NULL DEFAULT 'AUTH',
  ADD COLUMN IF NOT EXISTS "registrationDraft" JSONB;

-- Create agro_dealers
CREATE TABLE IF NOT EXISTS "agro_dealers" (
  "id" TEXT NOT NULL,
  "agroDealerId" TEXT NOT NULL,
  "verificationCode" TEXT NOT NULL,
  "businessName" TEXT NOT NULL,
  "businessType" TEXT,
  "ownerName" TEXT NOT NULL,
  "phoneNumber" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "businessAddress" TEXT,
  "state" TEXT NOT NULL,
  "lga" TEXT NOT NULL,
  "nin" TEXT,
  "cacNumber" TEXT,
  "description" TEXT,
  "logoUrl" TEXT,
  "productCategories" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "supportingDocs" JSONB,
  "isDraft" BOOLEAN NOT NULL DEFAULT false,
  "submittedAt" TIMESTAMP(3),
  "status" "RegistrationStatus" NOT NULL DEFAULT 'PENDING',
  "adminNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "agro_dealers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "agro_dealers_agroDealerId_key" ON "agro_dealers"("agroDealerId");
CREATE UNIQUE INDEX IF NOT EXISTS "agro_dealers_verificationCode_key" ON "agro_dealers"("verificationCode");
CREATE INDEX IF NOT EXISTS "agro_dealers_phoneNumber_idx" ON "agro_dealers"("phoneNumber");
CREATE INDEX IF NOT EXISTS "agro_dealers_email_idx" ON "agro_dealers"("email");
CREATE INDEX IF NOT EXISTS "agro_dealers_status_idx" ON "agro_dealers"("status");

-- Create off_takers
CREATE TABLE IF NOT EXISTS "off_takers" (
  "id" TEXT NOT NULL,
  "offTakerId" TEXT NOT NULL,
  "verificationCode" TEXT NOT NULL,
  "companyName" TEXT NOT NULL,
  "companyType" TEXT,
  "cacNumber" TEXT,
  "contactName" TEXT NOT NULL,
  "contactRole" TEXT,
  "officialEmail" TEXT NOT NULL,
  "phoneNumber" TEXT NOT NULL,
  "companyAddress" TEXT,
  "state" TEXT NOT NULL,
  "lga" TEXT NOT NULL,
  "description" TEXT,
  "logoUrl" TEXT,
  "supportingDocs" JSONB,
  "isDraft" BOOLEAN NOT NULL DEFAULT false,
  "submittedAt" TIMESTAMP(3),
  "status" "RegistrationStatus" NOT NULL DEFAULT 'PENDING',
  "adminNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "off_takers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "off_takers_offTakerId_key" ON "off_takers"("offTakerId");
CREATE UNIQUE INDEX IF NOT EXISTS "off_takers_verificationCode_key" ON "off_takers"("verificationCode");
CREATE INDEX IF NOT EXISTS "off_takers_phoneNumber_idx" ON "off_takers"("phoneNumber");
CREATE INDEX IF NOT EXISTS "off_takers_officialEmail_idx" ON "off_takers"("officialEmail");
CREATE INDEX IF NOT EXISTS "off_takers_status_idx" ON "off_takers"("status");

-- Extend mobile_accounts
ALTER TABLE "mobile_accounts"
  ADD COLUMN IF NOT EXISTS "fullName" TEXT,
  ADD COLUMN IF NOT EXISTS "state" TEXT,
  ADD COLUMN IF NOT EXISTS "lga" TEXT,
  ADD COLUMN IF NOT EXISTS "intendedRole" "MobileRole",
  ADD COLUMN IF NOT EXISTS "pinHash" TEXT,
  ADD COLUMN IF NOT EXISTS "pinUpdatedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "biometricEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "agroDealerId" TEXT,
  ADD COLUMN IF NOT EXISTS "offTakerId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "mobile_accounts_agroDealerId_key" ON "mobile_accounts"("agroDealerId");
CREATE UNIQUE INDEX IF NOT EXISTS "mobile_accounts_offTakerId_key" ON "mobile_accounts"("offTakerId");

DO $$ BEGIN
  ALTER TABLE "mobile_accounts"
    ADD CONSTRAINT "mobile_accounts_agroDealerId_fkey"
    FOREIGN KEY ("agroDealerId") REFERENCES "agro_dealers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "mobile_accounts"
    ADD CONSTRAINT "mobile_accounts_offTakerId_fkey"
    FOREIGN KEY ("offTakerId") REFERENCES "off_takers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Create supplier_products
CREATE TABLE IF NOT EXISTS "supplier_products" (
  "id" TEXT NOT NULL,
  "supplierId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "images" JSONB,
  "description" TEXT,
  "composition" TEXT,
  "availableQuantity" DOUBLE PRECISION,
  "unit" TEXT,
  "packaging" TEXT,
  "priceNgn" DOUBLE PRECISION,
  "nafdacNumber" TEXT,
  "regulatoryDocs" JSONB,
  "certifications" TEXT,
  "isSeed" BOOLEAN NOT NULL DEFAULT false,
  "seedName" TEXT,
  "cropType" TEXT,
  "variety" TEXT,
  "seedCategory" TEXT,
  "seedSource" TEXT,
  "nascCertDetails" TEXT,
  "germinationRate" DOUBLE PRECISION,
  "purityRate" DOUBLE PRECISION,
  "status" "RegistrationStatus" NOT NULL DEFAULT 'PENDING',
  "adminNote" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "reviewedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supplier_products_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "supplier_products_supplierId_idx" ON "supplier_products"("supplierId");
CREATE INDEX IF NOT EXISTS "supplier_products_status_idx" ON "supplier_products"("status");
DO $$ BEGIN
  ALTER TABLE "supplier_products"
    ADD CONSTRAINT "supplier_products_supplierId_fkey"
    FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Create off_taker_warehouses
CREATE TABLE IF NOT EXISTS "off_taker_warehouses" (
  "id" TEXT NOT NULL,
  "offTakerId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "lga" TEXT NOT NULL,
  "contactName" TEXT NOT NULL,
  "contactPhone" TEXT NOT NULL,
  "deliveryInstructions" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "off_taker_warehouses_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "off_taker_warehouses_offTakerId_idx" ON "off_taker_warehouses"("offTakerId");
DO $$ BEGIN
  ALTER TABLE "off_taker_warehouses"
    ADD CONSTRAINT "off_taker_warehouses_offTakerId_fkey"
    FOREIGN KEY ("offTakerId") REFERENCES "off_takers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Create off_taker_commodity_requirements
CREATE TABLE IF NOT EXISTS "off_taker_commodity_requirements" (
  "id" TEXT NOT NULL,
  "offTakerId" TEXT NOT NULL,
  "commodity" TEXT NOT NULL,
  "requiredQuantity" DOUBLE PRECISION NOT NULL,
  "unit" TEXT NOT NULL,
  "requiredGrade" TEXT,
  "variety" TEXT,
  "rawMaterialSpecs" TEXT,
  "moistureContent" TEXT,
  "preferredWarehouseId" TEXT,
  "deliveryPeriod" TEXT,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "off_taker_commodity_requirements_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "off_taker_commodity_requirements_offTakerId_idx" ON "off_taker_commodity_requirements"("offTakerId");
DO $$ BEGIN
  ALTER TABLE "off_taker_commodity_requirements"
    ADD CONSTRAINT "off_taker_commodity_requirements_offTakerId_fkey"
    FOREIGN KEY ("offTakerId") REFERENCES "off_takers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Create procurement_requests
CREATE TABLE IF NOT EXISTS "procurement_requests" (
  "id" TEXT NOT NULL,
  "requestCode" TEXT NOT NULL,
  "offTakerId" TEXT NOT NULL,
  "warehouseId" TEXT,
  "commodity" TEXT NOT NULL,
  "quantity" DOUBLE PRECISION NOT NULL,
  "unit" TEXT NOT NULL,
  "qualityRequirements" TEXT,
  "variety" TEXT,
  "moistureContent" TEXT,
  "deliveryAddress" TEXT,
  "deliveryPeriod" TEXT,
  "notes" TEXT,
  "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
  "emailSentAt" TIMESTAMP(3),
  "emailError" TEXT,
  "adminNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "procurement_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "procurement_requests_requestCode_key" ON "procurement_requests"("requestCode");
CREATE INDEX IF NOT EXISTS "procurement_requests_offTakerId_createdAt_idx" ON "procurement_requests"("offTakerId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "procurement_requests_status_idx" ON "procurement_requests"("status");
DO $$ BEGIN
  ALTER TABLE "procurement_requests"
    ADD CONSTRAINT "procurement_requests_offTakerId_fkey"
    FOREIGN KEY ("offTakerId") REFERENCES "off_takers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "procurement_requests"
    ADD CONSTRAINT "procurement_requests_warehouseId_fkey"
    FOREIGN KEY ("warehouseId") REFERENCES "off_taker_warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
