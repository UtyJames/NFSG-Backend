-- Store catalog / inventory items for Agro-Dealers
ALTER TABLE "agro_dealers"
  ADD COLUMN IF NOT EXISTS "catalogItems" JSONB;
