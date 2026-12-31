-- Stage 3 Production PostgreSQL Schema (Neon / Supabase)
-- Matches prisma/schema.prisma table & column names 1:1.
-- All monetary amounts are stored as BIGINT integer kobo (₦1.00 = 100 kobo).

DO $$ BEGIN
  CREATE TYPE "KycTier" AS ENUM ('TIER_1', 'TIER_2', 'TIER_3');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "LedgerDirection" AS ENUM ('DEBIT', 'CREDIT');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "TransactionType" AS ENUM (
    'DEPOSIT',
    'TRANSFER_OUT',
    'TRANSFER_IN',
    'BILL_PAYMENT',
    'VAULT_LOCK',
    'VAULT_UNLOCK'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "TransactionStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED', 'REVERSED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "WalletAccount" (
  "id"                  TEXT PRIMARY KEY,
  "userId"              TEXT NOT NULL UNIQUE,
  "holderName"          TEXT NOT NULL,
  "accountNumber"       TEXT NOT NULL UNIQUE,
  "bankName"            TEXT NOT NULL DEFAULT 'AtlasLearn Sandbox MFB',
  "bankCode"            TEXT NOT NULL DEFAULT '090999',
  "currency"            TEXT NOT NULL DEFAULT 'NGN',
  "balanceKobo"         BIGINT NOT NULL DEFAULT 0 CHECK ("balanceKobo" >= 0),
  "kycTier"             "KycTier" NOT NULL DEFAULT 'TIER_1',
  "bvnVerified"         BOOLEAN NOT NULL DEFAULT FALSE,
  "ninVerified"         BOOLEAN NOT NULL DEFAULT FALSE,
  "bvnLast4"            TEXT,
  "ninLast4"            TEXT,
  "pinHash"             TEXT,
  "pinSalt"             TEXT,
  "failedPinAttempts"   INTEGER NOT NULL DEFAULT 0,
  "pinLockedUntil"      TIMESTAMPTZ,
  "provider"            TEXT NOT NULL DEFAULT 'sandbox',
  "providerAccountRef"  TEXT,
  "createdAt"           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt"           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "BankTransaction" (
  "id"                  TEXT PRIMARY KEY,
  "walletId"            TEXT NOT NULL REFERENCES "WalletAccount"("id") ON DELETE CASCADE,
  "reference"           TEXT NOT NULL UNIQUE,
  "idempotencyKey"      TEXT NOT NULL UNIQUE,
  "type"                "TransactionType" NOT NULL,
  "status"              "TransactionStatus" NOT NULL DEFAULT 'COMPLETED',
  "amountKobo"          BIGINT NOT NULL CHECK ("amountKobo" > 0),
  "feeKobo"             BIGINT NOT NULL DEFAULT 0 CHECK ("feeKobo" >= 0),
  "counterpartyName"    TEXT NOT NULL,
  "counterpartyBank"    TEXT,
  "counterpartyAccount" TEXT,
  "narration"           TEXT NOT NULL,
  "category"            TEXT NOT NULL DEFAULT 'Other',
  "scamRiskLevel"       TEXT,
  "metadataJson"        JSONB,
  "createdAt"           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "BankTransaction_walletId_createdAt_idx"
  ON "BankTransaction"("walletId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "LedgerEntry" (
  "id"                TEXT PRIMARY KEY,
  "transactionId"     TEXT NOT NULL REFERENCES "BankTransaction"("id") ON DELETE CASCADE,
  "walletId"          TEXT REFERENCES "WalletAccount"("id") ON DELETE SET NULL,
  "ledgerAccount"     TEXT NOT NULL,
  "direction"         "LedgerDirection" NOT NULL,
  "amountKobo"        BIGINT NOT NULL CHECK ("amountKobo" > 0),
  "balanceAfterKobo"  BIGINT,
  "createdAt"         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "LedgerEntry_ledgerAccount_createdAt_idx"
  ON "LedgerEntry"("ledgerAccount", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "LedgerEntry_transactionId_idx"
  ON "LedgerEntry"("transactionId");

CREATE TABLE IF NOT EXISTS "SavingsVault" (
  "id"                TEXT PRIMARY KEY,
  "walletId"          TEXT NOT NULL REFERENCES "WalletAccount"("id") ON DELETE CASCADE,
  "name"              TEXT NOT NULL,
  "targetKobo"        BIGINT NOT NULL CHECK ("targetKobo" > 0),
  "balanceKobo"       BIGINT NOT NULL DEFAULT 0 CHECK ("balanceKobo" >= 0),
  "lockedUntil"       TIMESTAMPTZ,
  "autoSavePct"       INTEGER NOT NULL DEFAULT 0 CHECK ("autoSavePct" >= 0 AND "autoSavePct" <= 50),
  "createdAt"         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt"         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "SavingsVault_walletId_idx"
  ON "SavingsVault"("walletId");
