import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { analyzeScamOffline } from "../offline-engine.ts";
import { BankingError } from "./errors.ts";
import { NIGERIAN_BANKS, type BankingProviderAdapter } from "./baas-adapter.ts";
import {
  hashTransactionPin,
  isWeakPin,
  MAX_PIN_ATTEMPTS,
  PIN_LOCKOUT_MS,
  verifyTransactionPin,
} from "./pin.ts";
import {
  KYC_TIER_POLICIES,
  type BillCategory,
  type KycTier,
  type LedgerEntryRecord,
  type PublicWalletAccount,
  type SavingsVaultRecord,
  type WalletAccountRecord,
  type WalletSnapshot,
  type WalletTransactionRecord,
} from "./types.ts";

export interface PgClientLike {
  query: <T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ) => Promise<{ rows: T[] }>;
  release: () => void;
}

export interface PgPoolLike {
  connect: () => Promise<PgClientLike>;
}

const globalPg = globalThis as typeof globalThis & {
  __atlasLearnPgPool?: Pool;
};

export function isPostgresEnabled(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function getPgPool(): PgPoolLike {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new BankingError("DATABASE_URL is not configured.", 500, "DB_NOT_CONFIGURED");
  }

  if (!globalPg.__atlasLearnPgPool) {
    const pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
      ...(connectionString.includes("localhost") || connectionString.includes("sslmode=")
        ? {}
        : { ssl: { rejectUnauthorized: false } }),
    });
    // Handle idle disconnects cleanly when Neon compute scales to zero
    pool.on("error", (err) => {
      console.warn("[pg-pool] Idle client closed (Neon scale-to-zero or network reset):", err.message);
    });
    globalPg.__atlasLearnPgPool = pool;
  }
  return globalPg.__atlasLearnPgPool as unknown as PgPoolLike;
}

export async function withPgTransaction<T>(
  fn: (client: PgClientLike) => Promise<T>,
  poolOverride?: PgPoolLike
): Promise<T> {
  const pool = poolOverride || getPgPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

function makeRef(prefix: string): string {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${randomBytes(3)
    .toString("hex")
    .toUpperCase()}`;
}

function inferBudgetCategory(
  type: WalletTransactionRecord["type"],
  narration: string,
  billCategory?: BillCategory
): WalletTransactionRecord["budgetCategory"] {
  if (billCategory === "AIRTIME" || billCategory === "DATA" || billCategory === "ELECTRICITY") {
    return "Utilities";
  }
  if (billCategory === "CABLE") return "Entertainment";
  if (type === "VAULT_LOCK" || type === "VAULT_UNLOCK" || type === "DEPOSIT") return "Other";
  const lower = narration.toLowerCase();
  if (/food|lunch|dinner|chicken|grocery|restaurant|supermarket|shoprite/.test(lower)) return "Food";
  if (/uber|bolt|fuel|transport|bus|ride|flight/.test(lower)) return "Transport";
  if (/rent|hostel|estate|landlord|house/.test(lower)) return "Housing";
  if (/nepa|electric|airtime|data|wifi|bill|utility/.test(lower)) return "Utilities";
  if (/netflix|cinema|game|dstv|gotv|party|shopping/.test(lower)) return "Entertainment";
  return "Other";
}

interface WalletRow {
  id: string;
  userId: string;
  holderName: string;
  accountNumber: string;
  bankName: string;
  bankCode: string;
  currency: string;
  balanceKobo: string | number;
  kycTier: KycTier;
  bvnVerified: boolean;
  ninVerified: boolean;
  bvnLast4: string | null;
  ninLast4: string | null;
  pinHash: string | null;
  pinSalt: string | null;
  failedPinAttempts: number;
  pinLockedUntil: string | Date | null;
  provider: string;
  createdAt: string | Date;
  updatedAt: string | Date;
}

interface TxRow {
  id: string;
  walletId: string;
  reference: string;
  idempotencyKey: string;
  type: WalletTransactionRecord["type"];
  status: WalletTransactionRecord["status"];
  amountKobo: string | number;
  feeKobo: string | number;
  counterpartyName: string;
  counterpartyBank: string | null;
  counterpartyAccount: string | null;
  narration: string;
  category: WalletTransactionRecord["budgetCategory"];
  scamRiskLevel: "Low" | "Medium" | "High" | null;
  metadataJson: { token?: string } | null;
  createdAt: string | Date;
}

interface LedgerRow {
  id: string;
  transactionId: string;
  reference?: string;
  ledgerAccount: string;
  direction: "DEBIT" | "CREDIT";
  amountKobo: string | number;
  balanceAfterKobo: string | number | null;
  createdAt: string | Date;
}

interface VaultRow {
  id: string;
  walletId: string;
  name: string;
  targetKobo: string | number;
  balanceKobo: string | number;
  lockedUntil: string | Date | null;
  autoSavePct: number;
  createdAt: string | Date;
}

function toIso(d: string | Date | null | undefined): string {
  if (!d) return new Date().toISOString();
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

function mapWalletRow(row: WalletRow): WalletAccountRecord {
  return {
    id: row.id,
    userId: row.userId,
    holderName: row.holderName,
    accountNumber: row.accountNumber,
    bankName: row.bankName,
    bankCode: row.bankCode,
    currency: "NGN",
    balanceKobo: Number(row.balanceKobo),
    kycTier: row.kycTier,
    bvnVerified: row.bvnVerified,
    ninVerified: row.ninVerified,
    bvnLast4: row.bvnLast4 ?? undefined,
    ninLast4: row.ninLast4 ?? undefined,
    pinHash: row.pinHash ?? undefined,
    pinSalt: row.pinSalt ?? undefined,
    failedPinAttempts: Number(row.failedPinAttempts || 0),
    pinLockedUntil: row.pinLockedUntil ? toIso(row.pinLockedUntil) : null,
    provider:
      row.provider === "monnify" ||
      row.provider === "anchor" ||
      row.provider === "bloc" ||
      row.provider === "safehaven"
        ? row.provider
        : "sandbox",
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapTxRow(row: TxRow): WalletTransactionRecord {
  return {
    id: row.id,
    walletId: row.walletId,
    reference: row.reference,
    idempotencyKey: row.idempotencyKey,
    type: row.type,
    status: row.status,
    amountKobo: Number(row.amountKobo),
    feeKobo: Number(row.feeKobo),
    counterpartyName: row.counterpartyName,
    counterpartyBank: row.counterpartyBank ?? undefined,
    counterpartyAccount: row.counterpartyAccount ?? undefined,
    narration: row.narration,
    budgetCategory: row.category || "Other",
    scamRiskLevel: row.scamRiskLevel ?? undefined,
    token: row.metadataJson?.token,
    createdAt: toIso(row.createdAt),
  };
}

function mapVaultRow(row: VaultRow): SavingsVaultRecord {
  return {
    id: row.id,
    walletId: row.walletId,
    name: row.name,
    targetKobo: Number(row.targetKobo),
    balanceKobo: Number(row.balanceKobo),
    lockedUntil: row.lockedUntil ? toIso(row.lockedUntil) : null,
    autoSavePct: Number(row.autoSavePct || 0),
    createdAt: toIso(row.createdAt),
  };
}

async function insertDoubleEntry(
  client: PgClientLike,
  tx: WalletTransactionRecord,
  walletId: string,
  debitAccount: string,
  creditAccount: string,
  amountKobo: number,
  walletBalanceAfterKobo?: number
) {
  const debitId = `le_${randomBytes(5).toString("hex")}`;
  const creditId = `le_${randomBytes(5).toString("hex")}`;

  await client.query(
    `INSERT INTO "LedgerEntry" ("id","transactionId","walletId","ledgerAccount","direction","amountKobo","balanceAfterKobo","createdAt")
     VALUES ($1,$2,$3,$4,'DEBIT',$5,$6,$7), ($8,$2,$3,$9,'CREDIT',$5,$10,$7)`,
    [
      debitId,
      tx.id,
      walletId,
      debitAccount,
      amountKobo,
      debitAccount.startsWith("wallet:") ? walletBalanceAfterKobo ?? null : null,
      tx.createdAt,
      creditId,
      creditAccount,
      creditAccount.startsWith("wallet:") ? walletBalanceAfterKobo ?? null : null,
    ]
  );
}

async function insertTransaction(
  client: PgClientLike,
  tx: WalletTransactionRecord,
  metadata?: Record<string, unknown>
) {
  await client.query(
    `INSERT INTO "BankTransaction" (
      "id","walletId","reference","idempotencyKey","type","status",
      "amountKobo","feeKobo","counterpartyName","counterpartyBank","counterpartyAccount",
      "narration","category","scamRiskLevel","metadataJson","createdAt"
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      tx.id,
      tx.walletId,
      tx.reference,
      tx.idempotencyKey,
      tx.type,
      tx.status,
      tx.amountKobo,
      tx.feeKobo,
      tx.counterpartyName,
      tx.counterpartyBank ?? null,
      tx.counterpartyAccount ?? null,
      tx.narration,
      tx.budgetCategory,
      tx.scamRiskLevel ?? null,
      metadata ? JSON.stringify(metadata) : tx.token ? JSON.stringify({ token: tx.token }) : null,
      tx.createdAt,
    ]
  );
}

async function getDailyOutflowKobo(client: PgClientLike, walletId: string): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const res = await client.query<{ total: string | null }>(
    `SELECT COALESCE(SUM("amountKobo" + "feeKobo"), 0) AS total
     FROM "BankTransaction"
     WHERE "walletId" = $1
       AND "createdAt" >= $2
       AND "type" IN ('TRANSFER_OUT', 'BILL_PAYMENT')
       AND "status" != 'REVERSED'`,
    [walletId, startOfDay.toISOString()]
  );
  return Number(res.rows[0]?.total || 0);
}

async function loadSnapshot(client: PgClientLike, account: WalletAccountRecord): Promise<WalletSnapshot> {
  const txRes = await client.query<TxRow>(
    `SELECT * FROM "BankTransaction" WHERE "walletId" = $1 ORDER BY "createdAt" DESC LIMIT 50`,
    [account.id]
  );
  const ledgerRes = await client.query<LedgerRow>(
    `SELECT le.*, bt."reference"
     FROM "LedgerEntry" le
     JOIN "BankTransaction" bt ON bt."id" = le."transactionId"
     WHERE le."walletId" = $1
     ORDER BY le."createdAt" DESC
     LIMIT 100`,
    [account.id]
  );
  const totalsRes = await client.query<{ direction: "DEBIT" | "CREDIT"; total: string }>(
    `SELECT "direction", COALESCE(SUM("amountKobo"), 0) AS total
     FROM "LedgerEntry"
     WHERE "walletId" = $1
     GROUP BY "direction"`,
    [account.id]
  );
  const vaultRes = await client.query<VaultRow>(
    `SELECT * FROM "SavingsVault" WHERE "walletId" = $1 ORDER BY "createdAt" DESC`,
    [account.id]
  );
  const dailyUsed = await getDailyOutflowKobo(client, account.id);

  let totalDebitsKobo = 0;
  let totalCreditsKobo = 0;
  for (const row of totalsRes.rows) {
    if (row.direction === "DEBIT") totalDebitsKobo = Number(row.total);
    else totalCreditsKobo = Number(row.total);
  }

  const vaults = vaultRes.rows.map(mapVaultRow);
  const policy = KYC_TIER_POLICIES[account.kycTier];
  const { pinHash, pinSalt, ...rest } = account;

  const publicAccount: PublicWalletAccount = {
    ...rest,
    hasPin: Boolean(pinHash && pinSalt),
    dailyOutflowUsedKobo: dailyUsed,
    dailyOutflowLimitKobo: policy.dailyOutflowLimitKobo,
    maxBalanceKobo: policy.maxBalanceKobo,
    totalVaultBalanceKobo: vaults.reduce((s, v) => s + v.balanceKobo, 0),
  };

  const ledgerEntries: LedgerEntryRecord[] = ledgerRes.rows.map((r) => ({
    id: r.id,
    transactionId: r.transactionId,
    reference: r.reference || r.transactionId,
    ledgerAccount: r.ledgerAccount,
    direction: r.direction,
    amountKobo: Number(r.amountKobo),
    balanceAfterKobo: r.balanceAfterKobo === null ? undefined : Number(r.balanceAfterKobo),
    createdAt: toIso(r.createdAt),
  }));

  return {
    account: publicAccount,
    transactions: txRes.rows.map(mapTxRow),
    ledgerEntries,
    vaults,
    ledgerBalanced: totalDebitsKobo === totalCreditsKobo,
    totalDebitsKobo,
    totalCreditsKobo,
  };
}

async function ensureWalletLocked(
  client: PgClientLike,
  userId: string,
  holderName: string,
  provider: BankingProviderAdapter
): Promise<WalletAccountRecord> {
  const existing = await client.query<WalletRow>(
    `SELECT * FROM "WalletAccount" WHERE "userId" = $1 FOR UPDATE`,
    [userId]
  );
  if (existing.rows[0]) {
    return mapWalletRow(existing.rows[0]);
  }

  const nuban = await provider.issueVirtualNuban(userId, holderName);
  const now = new Date().toISOString();
  const walletId = `wal_${randomBytes(6).toString("hex")}`;
  // Seed ₦50,000 ONLY in sandbox mode; live rails always start at ₦0.00
  const seedAmountKobo = provider.providerName === "sandbox" ? 50_000 * 100 : 0;

  await client.query(
    `INSERT INTO "WalletAccount" (
      "id","userId","holderName","accountNumber","bankName","bankCode",
      "currency","balanceKobo","kycTier","provider","providerAccountRef","createdAt","updatedAt"
    ) VALUES ($1,$2,$3,$4,$5,$6,'NGN',$7,'TIER_1',$8,$9,$10,$10)`,
    [
      walletId,
      userId,
      holderName.trim() || "Atlas Scholar",
      nuban.accountNumber,
      nuban.bankName,
      nuban.bankCode,
      seedAmountKobo,
      provider.providerName,
      nuban.providerAccountRef ?? null,
      now,
    ]
  );

  if (seedAmountKobo > 0) {
    const seedTx: WalletTransactionRecord = {
      id: `tx_${randomBytes(6).toString("hex")}`,
      walletId,
      reference: makeRef("DEP"),
      idempotencyKey: `seed_${userId}`,
      type: "DEPOSIT",
      status: "COMPLETED",
      amountKobo: seedAmountKobo,
      feeKobo: 0,
      counterpartyName: "AtlasLearn Sandbox Treasury",
      counterpartyBank: "Sandbox Settlement",
      narration: "Initial Sandbox Wallet Credit",
      budgetCategory: "Other",
      createdAt: now,
    };
    await insertTransaction(client, seedTx);
    await insertDoubleEntry(
      client,
      seedTx,
      walletId,
      "clearing:deposit",
      `wallet:${walletId}`,
      seedAmountKobo,
      seedAmountKobo
    );
  }

  const created = await client.query<WalletRow>(
    `SELECT * FROM "WalletAccount" WHERE "id" = $1 FOR UPDATE`,
    [walletId]
  );
  return mapWalletRow(created.rows[0]);
}

async function assertValidPinPg(
  client: PgClientLike,
  acc: WalletAccountRecord,
  pin: string
): Promise<void> {
  if (!acc.pinHash || !acc.pinSalt) {
    throw new BankingError(
      "Set a 4-digit transaction PIN in Security before making outgoing payments.",
      403,
      "PIN_NOT_SET"
    );
  }

  if (acc.pinLockedUntil && new Date(acc.pinLockedUntil).getTime() > Date.now()) {
    const mins = Math.ceil((new Date(acc.pinLockedUntil).getTime() - Date.now()) / 60_000);
    throw new BankingError(
      `PIN is temporarily locked after too many failed attempts. Try again in ${mins} minute(s).`,
      423,
      "PIN_LOCKED"
    );
  }

  const ok = verifyTransactionPin(pin, acc.pinHash, acc.pinSalt);
  if (!ok) {
    const nextAttempts = acc.failedPinAttempts + 1;
    if (nextAttempts >= MAX_PIN_ATTEMPTS) {
      const lockedUntil = new Date(Date.now() + PIN_LOCKOUT_MS).toISOString();
      await client.query(
        `UPDATE "WalletAccount" SET "failedPinAttempts" = 0, "pinLockedUntil" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
        [lockedUntil, acc.id]
      );
      throw new BankingError(
        "Too many incorrect PIN attempts. Wallet outgoing transfers locked for 15 minutes.",
        423,
        "PIN_LOCKED"
      );
    }

    await client.query(
      `UPDATE "WalletAccount" SET "failedPinAttempts" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
      [nextAttempts, acc.id]
    );
    const remaining = MAX_PIN_ATTEMPTS - nextAttempts;
    throw new BankingError(
      `Incorrect transaction PIN. ${remaining} attempt(s) remaining.`,
      401,
      "INVALID_PIN"
    );
  }

  if (acc.failedPinAttempts > 0 || acc.pinLockedUntil) {
    await client.query(
      `UPDATE "WalletAccount" SET "failedPinAttempts" = 0, "pinLockedUntil" = NULL, "updatedAt" = NOW() WHERE "id" = $1`,
      [acc.id]
    );
  }
}

async function applyDepositToLockedAccount(
  client: PgClientLike,
  acc: WalletAccountRecord,
  params: {
    amountKobo: number;
    senderName: string;
    senderBank?: string;
    narration: string;
    idempotencyKey: string;
  }
): Promise<{ snapshot: WalletSnapshot; transaction: WalletTransactionRecord; idempotentReplay: boolean }> {
  const existingTx = await client.query<TxRow>(
    `SELECT * FROM "BankTransaction" WHERE "idempotencyKey" = $1`,
    [params.idempotencyKey]
  );
  if (existingTx.rows[0]) {
    return {
      snapshot: await loadSnapshot(client, acc),
      transaction: mapTxRow(existingTx.rows[0]),
      idempotentReplay: true,
    };
  }

  const policy = KYC_TIER_POLICIES[acc.kycTier];
  if (policy.maxBalanceKobo !== null && acc.balanceKobo + params.amountKobo > policy.maxBalanceKobo) {
    throw new BankingError(
      `Deposit exceeds ${policy.label} maximum wallet balance of ₦${(
        policy.maxBalanceKobo / 100
      ).toLocaleString()}. Verify BVN/NIN to raise your limit.`,
      403,
      "MAX_BALANCE_EXCEEDED"
    );
  }

  const now = new Date().toISOString();
  acc.balanceKobo += params.amountKobo;
  await client.query(
    `UPDATE "WalletAccount" SET "balanceKobo" = $1, "updatedAt" = $2 WHERE "id" = $3`,
    [acc.balanceKobo, now, acc.id]
  );

  const tx: WalletTransactionRecord = {
    id: `tx_${randomBytes(6).toString("hex")}`,
    walletId: acc.id,
    reference: makeRef("DEP"),
    idempotencyKey: params.idempotencyKey,
    type: "DEPOSIT",
    status: "COMPLETED",
    amountKobo: params.amountKobo,
    feeKobo: 0,
    counterpartyName: params.senderName,
    counterpartyBank: params.senderBank || "NIP Instant Transfer",
    narration: params.narration,
    budgetCategory: "Other",
    createdAt: now,
  };

  await insertTransaction(client, tx);
  await insertDoubleEntry(
    client,
    tx,
    acc.id,
    "clearing:deposit",
    `wallet:${acc.id}`,
    params.amountKobo,
    acc.balanceKobo
  );

  const autoVaultRes = await client.query<VaultRow>(
    `SELECT * FROM "SavingsVault" WHERE "walletId" = $1 AND "autoSavePct" > 0 ORDER BY "createdAt" DESC LIMIT 1 FOR UPDATE`,
    [acc.id]
  );
  const autoVault = autoVaultRes.rows[0] ? mapVaultRow(autoVaultRes.rows[0]) : null;
  if (autoVault) {
    const autoAmountKobo = Math.floor((params.amountKobo * autoVault.autoSavePct) / 100);
    if (autoAmountKobo > 0 && acc.balanceKobo >= autoAmountKobo) {
      acc.balanceKobo -= autoAmountKobo;
      const nextVaultBalance = autoVault.balanceKobo + autoAmountKobo;
      await client.query(
        `UPDATE "WalletAccount" SET "balanceKobo" = $1, "updatedAt" = $2 WHERE "id" = $3`,
        [acc.balanceKobo, now, acc.id]
      );
      await client.query(
        `UPDATE "SavingsVault" SET "balanceKobo" = $1, "updatedAt" = $2 WHERE "id" = $3`,
        [nextVaultBalance, now, autoVault.id]
      );

      const autoTx: WalletTransactionRecord = {
        id: `tx_${randomBytes(6).toString("hex")}`,
        walletId: acc.id,
        reference: makeRef("VLT"),
        idempotencyKey: `${params.idempotencyKey}:autosave`,
        type: "VAULT_LOCK",
        status: "COMPLETED",
        amountKobo: autoAmountKobo,
        feeKobo: 0,
        counterpartyName: `Auto-Save: ${autoVault.name}`,
        narration: `${autoVault.autoSavePct}% auto-save from deposit`,
        budgetCategory: "Other",
        createdAt: now,
      };
      await insertTransaction(client, autoTx);
      await insertDoubleEntry(
        client,
        autoTx,
        acc.id,
        `wallet:${acc.id}`,
        `vault:${autoVault.id}`,
        autoAmountKobo,
        acc.balanceKobo
      );
    }
  }

  return { snapshot: await loadSnapshot(client, acc), transaction: tx, idempotentReplay: false };
}

export async function pgGetOrCreateWallet(
  userId: string,
  holderName: string,
  provider: BankingProviderAdapter,
  poolOverride?: PgPoolLike
): Promise<WalletSnapshot> {
  return withPgTransaction(async (client) => {
    const acc = await ensureWalletLocked(client, userId, holderName, provider);
    return loadSnapshot(client, acc);
  }, poolOverride);
}

export async function pgSetWalletPin(
  userId: string,
  pin: string,
  currentPin: string | undefined,
  holderName: string,
  provider: BankingProviderAdapter,
  poolOverride?: PgPoolLike
): Promise<WalletSnapshot> {
  if (isWeakPin(pin)) {
    throw new BankingError(
      "PIN is too easy to guess (e.g. 0000, 1234, 1111). Choose a stronger 4-digit PIN.",
      400,
      "WEAK_PIN"
    );
  }

  return withPgTransaction(async (client) => {
    const acc = await ensureWalletLocked(client, userId, holderName, provider);
    if (acc.pinHash && acc.pinSalt) {
      if (!currentPin) {
        throw new BankingError("Current PIN is required to change your PIN.", 400, "CURRENT_PIN_REQUIRED");
      }
      await assertValidPinPg(client, acc, currentPin);
    }

    const { hash, salt } = hashTransactionPin(pin);
    await client.query(
      `UPDATE "WalletAccount"
       SET "pinHash" = $1, "pinSalt" = $2, "failedPinAttempts" = 0, "pinLockedUntil" = NULL, "updatedAt" = NOW()
       WHERE "id" = $3`,
      [hash, salt, acc.id]
    );
    acc.pinHash = hash;
    acc.pinSalt = salt;
    acc.failedPinAttempts = 0;
    acc.pinLockedUntil = null;
    return loadSnapshot(client, acc);
  }, poolOverride);
}

export async function pgDepositToWallet(
  params: {
    userId: string;
    holderName?: string;
    amountKobo: number;
    senderName: string;
    narration: string;
    idempotencyKey: string;
  },
  provider: BankingProviderAdapter,
  poolOverride?: PgPoolLike
) {
  return withPgTransaction(async (client) => {
    const acc = await ensureWalletLocked(client, params.userId, params.holderName || "Atlas Scholar", provider);
    return applyDepositToLockedAccount(client, acc, params);
  }, poolOverride);
}

export async function pgDepositByAccountNumber(
  params: {
    accountNumber: string;
    amountKobo: number;
    senderName: string;
    senderBank?: string;
    narration: string;
    idempotencyKey: string;
  },
  poolOverride?: PgPoolLike
) {
  return withPgTransaction(async (client) => {
    const res = await client.query<WalletRow>(
      `SELECT * FROM "WalletAccount" WHERE "accountNumber" = $1 FOR UPDATE`,
      [params.accountNumber]
    );
    if (!res.rows[0]) {
      throw new BankingError(
        `No wallet found for virtual NUBAN ${params.accountNumber}.`,
        404,
        "WALLET_NOT_FOUND"
      );
    }
    const acc = mapWalletRow(res.rows[0]);
    return applyDepositToLockedAccount(client, acc, params);
  }, poolOverride);
}

export async function pgExecuteTransfer(
  params: {
    userId: string;
    holderName?: string;
    bankCode: string;
    accountNumber: string;
    recipientName: string;
    amountKobo: number;
    narration: string;
    pin: string;
    idempotencyKey: string;
    confirmHighRisk?: boolean;
  },
  provider: BankingProviderAdapter,
  poolOverride?: PgPoolLike
) {
  const bank = NIGERIAN_BANKS.find((b) => b.code === params.bankCode);
  if (!bank) {
    throw new BankingError("Unsupported destination bank code.", 400, "INVALID_BANK");
  }

  const scamScan = analyzeScamOffline(`${params.recipientName} ${params.narration}`);
  if (scamScan.riskLevel === "High" && !params.confirmHighRisk) {
    throw new BankingError(
      "Scam Shield flagged this transfer as HIGH RISK. Review the warning before confirming.",
      409,
      "SCAM_RISK_WARNING",
      {
        riskLevel: scamScan.riskLevel,
        confidence: scamScan.confidence,
        triggers: scamScan.suspiciousKeywords,
        explanation: scamScan.explanation,
        tips: scamScan.tips,
      }
    );
  }

  return withPgTransaction(async (client) => {
    const acc = await ensureWalletLocked(client, params.userId, params.holderName || "Atlas Scholar", provider);

    const existingTx = await client.query<TxRow>(
      `SELECT * FROM "BankTransaction" WHERE "idempotencyKey" = $1`,
      [params.idempotencyKey]
    );
    if (existingTx.rows[0]) {
      return {
        snapshot: await loadSnapshot(client, acc),
        transaction: mapTxRow(existingTx.rows[0]),
        idempotentReplay: true,
      };
    }

    await assertValidPinPg(client, acc, params.pin);

    const reference = makeRef("NIP");
    const nipResult = await provider.executeNipTransfer({
      bankCode: bank.code,
      accountNumber: params.accountNumber,
      amountKobo: params.amountKobo,
      reference,
      recipientName: params.recipientName,
      narration: params.narration,
    });

    const totalDebitKobo = params.amountKobo + nipResult.feeKobo;
    const policy = KYC_TIER_POLICIES[acc.kycTier];
    const used = await getDailyOutflowKobo(client, acc.id);
    if (used + totalDebitKobo > policy.dailyOutflowLimitKobo) {
      throw new BankingError(
        `Exceeds ${policy.label} daily outflow limit of ₦${(
          policy.dailyOutflowLimitKobo / 100
        ).toLocaleString()}. Upgrade KYC tier to increase your limit.`,
        403,
        "DAILY_LIMIT_EXCEEDED"
      );
    }

    if (acc.balanceKobo < totalDebitKobo) {
      throw new BankingError(
        `Insufficient wallet balance. Required ₦${(totalDebitKobo / 100).toLocaleString()} (including ₦${(
          nipResult.feeKobo / 100
        ).toLocaleString()} NIP fee).`,
        400,
        "INSUFFICIENT_FUNDS"
      );
    }

    const now = new Date().toISOString();
    acc.balanceKobo -= totalDebitKobo;
    await client.query(
      `UPDATE "WalletAccount" SET "balanceKobo" = $1, "updatedAt" = $2 WHERE "id" = $3`,
      [acc.balanceKobo, now, acc.id]
    );

    const tx: WalletTransactionRecord = {
      id: `tx_${randomBytes(6).toString("hex")}`,
      walletId: acc.id,
      reference,
      idempotencyKey: params.idempotencyKey,
      type: "TRANSFER_OUT",
      status: nipResult.status,
      amountKobo: params.amountKobo,
      feeKobo: nipResult.feeKobo,
      counterpartyName: params.recipientName,
      counterpartyBank: bank.name,
      counterpartyAccount: params.accountNumber,
      narration: params.narration,
      budgetCategory: inferBudgetCategory("TRANSFER_OUT", params.narration),
      scamRiskLevel: scamScan.riskLevel,
      createdAt: now,
    };

    await insertTransaction(client, tx, { providerRef: nipResult.providerRef });
    await insertDoubleEntry(
      client,
      tx,
      acc.id,
      `wallet:${acc.id}`,
      "clearing:nip",
      params.amountKobo,
      acc.balanceKobo + nipResult.feeKobo
    );
    if (nipResult.feeKobo > 0) {
      await insertDoubleEntry(
        client,
        tx,
        acc.id,
        `wallet:${acc.id}`,
        "revenue:nip_fees",
        nipResult.feeKobo,
        acc.balanceKobo
      );
    }

    return { snapshot: await loadSnapshot(client, acc), transaction: tx, idempotentReplay: false };
  }, poolOverride);
}

export async function pgReconcileTransferWebhook(
  params: {
    reference: string;
    outcome: "COMPLETED" | "REVERSED";
    reason?: string;
  },
  poolOverride?: PgPoolLike
): Promise<{ updated: boolean; idempotentReplay: boolean; status: WalletTransactionRecord["status"] }> {
  return withPgTransaction(async (client) => {
    const txRes = await client.query<TxRow>(
      `SELECT * FROM "BankTransaction" WHERE "reference" = $1 FOR UPDATE`,
      [params.reference]
    );
    if (!txRes.rows[0]) {
      throw new BankingError(`Transfer reference ${params.reference} not found.`, 404, "TX_NOT_FOUND");
    }

    const tx = mapTxRow(txRes.rows[0]);
    if (tx.status === params.outcome) {
      return { updated: false, idempotentReplay: true, status: tx.status };
    }

    if (params.outcome === "COMPLETED") {
      await client.query(`UPDATE "BankTransaction" SET "status" = 'COMPLETED' WHERE "id" = $1`, [tx.id]);
      return { updated: true, idempotentReplay: false, status: "COMPLETED" };
    }

    // Reversal: credit principal + fee back to user's wallet with balanced double-entry rows
    const walletRes = await client.query<WalletRow>(
      `SELECT * FROM "WalletAccount" WHERE "id" = $1 FOR UPDATE`,
      [tx.walletId]
    );
    const acc = mapWalletRow(walletRes.rows[0]);
    const refundTotal = tx.amountKobo + tx.feeKobo;
    acc.balanceKobo += refundTotal;

    await client.query(
      `UPDATE "WalletAccount" SET "balanceKobo" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
      [acc.balanceKobo, acc.id]
    );
    await client.query(`UPDATE "BankTransaction" SET "status" = 'REVERSED' WHERE "id" = $1`, [tx.id]);

    const revTx: WalletTransactionRecord = {
      id: `tx_${randomBytes(6).toString("hex")}`,
      walletId: acc.id,
      reference: makeRef("REV"),
      idempotencyKey: `rev:${tx.reference}`,
      type: "DEPOSIT",
      status: "COMPLETED",
      amountKobo: refundTotal,
      feeKobo: 0,
      counterpartyName: "NIP Transfer Reversal",
      counterpartyBank: tx.counterpartyBank,
      narration: params.reason || `Reversal for failed transfer ${tx.reference}`,
      budgetCategory: "Other",
      createdAt: new Date().toISOString(),
    };
    await insertTransaction(client, revTx, { reversedReference: tx.reference });
    await insertDoubleEntry(
      client,
      revTx,
      acc.id,
      "clearing:nip",
      `wallet:${acc.id}`,
      tx.amountKobo,
      acc.balanceKobo - tx.feeKobo
    );
    if (tx.feeKobo > 0) {
      await insertDoubleEntry(
        client,
        revTx,
        acc.id,
        "revenue:nip_fees",
        `wallet:${acc.id}`,
        tx.feeKobo,
        acc.balanceKobo
      );
    }

    return { updated: true, idempotentReplay: false, status: "REVERSED" };
  }, poolOverride);
}

export async function pgPayBill(
  params: {
    userId: string;
    holderName?: string;
    category: BillCategory;
    provider: string;
    customerRef: string;
    planName?: string;
    amountKobo: number;
    pin: string;
    idempotencyKey: string;
  },
  provider: BankingProviderAdapter,
  poolOverride?: PgPoolLike
) {
  return withPgTransaction(async (client) => {
    const acc = await ensureWalletLocked(client, params.userId, params.holderName || "Atlas Scholar", provider);

    const existingTx = await client.query<TxRow>(
      `SELECT * FROM "BankTransaction" WHERE "idempotencyKey" = $1`,
      [params.idempotencyKey]
    );
    if (existingTx.rows[0]) {
      return {
        snapshot: await loadSnapshot(client, acc),
        transaction: mapTxRow(existingTx.rows[0]),
        idempotentReplay: true,
      };
    }

    await assertValidPinPg(client, acc, params.pin);

    const reference = makeRef("BILL");
    const result = await provider.fulfillBillPayment({
      category: params.category,
      provider: params.provider,
      customerRef: params.customerRef,
      amountKobo: params.amountKobo,
      reference,
    });

    const totalDebitKobo = params.amountKobo + result.feeKobo;
    const policy = KYC_TIER_POLICIES[acc.kycTier];
    const used = await getDailyOutflowKobo(client, acc.id);
    if (used + totalDebitKobo > policy.dailyOutflowLimitKobo) {
      throw new BankingError(
        `Exceeds ${policy.label} daily outflow limit of ₦${(
          policy.dailyOutflowLimitKobo / 100
        ).toLocaleString()}. Upgrade KYC tier to increase your limit.`,
        403,
        "DAILY_LIMIT_EXCEEDED"
      );
    }

    if (acc.balanceKobo < totalDebitKobo) {
      throw new BankingError(
        `Insufficient wallet balance for bill payment (₦${(totalDebitKobo / 100).toLocaleString()} required).`,
        400,
        "INSUFFICIENT_FUNDS"
      );
    }

    const now = new Date().toISOString();
    acc.balanceKobo -= totalDebitKobo;
    await client.query(
      `UPDATE "WalletAccount" SET "balanceKobo" = $1, "updatedAt" = $2 WHERE "id" = $3`,
      [acc.balanceKobo, now, acc.id]
    );

    const narration = params.planName
      ? `${params.provider} ${params.planName} (${params.customerRef})`
      : `${params.provider} ${params.category} (${params.customerRef})`;

    const tx: WalletTransactionRecord = {
      id: `tx_${randomBytes(6).toString("hex")}`,
      walletId: acc.id,
      reference,
      idempotencyKey: params.idempotencyKey,
      type: "BILL_PAYMENT",
      status: result.status,
      amountKobo: params.amountKobo,
      feeKobo: result.feeKobo,
      counterpartyName: params.provider,
      counterpartyAccount: params.customerRef,
      narration,
      budgetCategory: inferBudgetCategory("BILL_PAYMENT", narration, params.category),
      token: result.token,
      createdAt: now,
    };

    await insertTransaction(client, tx, { providerRef: result.providerRef, token: result.token });
    await insertDoubleEntry(
      client,
      tx,
      acc.id,
      `wallet:${acc.id}`,
      "clearing:bills",
      params.amountKobo,
      acc.balanceKobo + result.feeKobo
    );
    if (result.feeKobo > 0) {
      await insertDoubleEntry(
        client,
        tx,
        acc.id,
        `wallet:${acc.id}`,
        "revenue:bill_fees",
        result.feeKobo,
        acc.balanceKobo
      );
    }

    return { snapshot: await loadSnapshot(client, acc), transaction: tx, idempotentReplay: false };
  }, poolOverride);
}

export async function pgCreateSavingsVault(
  params: {
    userId: string;
    holderName?: string;
    name: string;
    targetKobo: number;
    lockDays: number;
    autoSavePct: number;
  },
  provider: BankingProviderAdapter,
  poolOverride?: PgPoolLike
) {
  return withPgTransaction(async (client) => {
    const acc = await ensureWalletLocked(client, params.userId, params.holderName || "Atlas Scholar", provider);
    const now = new Date();
    const lockedUntil =
      params.lockDays > 0
        ? new Date(now.getTime() + params.lockDays * 24 * 60 * 60 * 1000).toISOString()
        : null;
    const vault: SavingsVaultRecord = {
      id: `vlt_${randomBytes(5).toString("hex")}`,
      walletId: acc.id,
      name: params.name,
      targetKobo: params.targetKobo,
      balanceKobo: 0,
      lockedUntil,
      autoSavePct: params.autoSavePct,
      createdAt: now.toISOString(),
    };

    await client.query(
      `INSERT INTO "SavingsVault" ("id","walletId","name","targetKobo","balanceKobo","lockedUntil","autoSavePct","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,0,$5,$6,$7,$7)`,
      [vault.id, vault.walletId, vault.name, vault.targetKobo, vault.lockedUntil, vault.autoSavePct, vault.createdAt]
    );

    return { snapshot: await loadSnapshot(client, acc), vault };
  }, poolOverride);
}

export async function pgFundSavingsVault(
  params: {
    userId: string;
    holderName?: string;
    vaultId: string;
    amountKobo: number;
    pin: string;
    idempotencyKey: string;
  },
  provider: BankingProviderAdapter,
  poolOverride?: PgPoolLike
) {
  return withPgTransaction(async (client) => {
    const acc = await ensureWalletLocked(client, params.userId, params.holderName || "Atlas Scholar", provider);
    const existingTx = await client.query<TxRow>(
      `SELECT * FROM "BankTransaction" WHERE "idempotencyKey" = $1`,
      [params.idempotencyKey]
    );
    if (existingTx.rows[0]) {
      return {
        snapshot: await loadSnapshot(client, acc),
        transaction: mapTxRow(existingTx.rows[0]),
        idempotentReplay: true,
      };
    }

    await assertValidPinPg(client, acc, params.pin);

    const vaultRes = await client.query<VaultRow>(
      `SELECT * FROM "SavingsVault" WHERE "id" = $1 AND "walletId" = $2 FOR UPDATE`,
      [params.vaultId, acc.id]
    );
    if (!vaultRes.rows[0]) {
      throw new BankingError("Target savings vault not found.", 404, "VAULT_NOT_FOUND");
    }
    const vault = mapVaultRow(vaultRes.rows[0]);

    if (acc.balanceKobo < params.amountKobo) {
      throw new BankingError("Insufficient wallet balance to fund this vault.", 400, "INSUFFICIENT_FUNDS");
    }

    const now = new Date().toISOString();
    acc.balanceKobo -= params.amountKobo;
    const nextVaultBal = vault.balanceKobo + params.amountKobo;

    await client.query(
      `UPDATE "WalletAccount" SET "balanceKobo" = $1, "updatedAt" = $2 WHERE "id" = $3`,
      [acc.balanceKobo, now, acc.id]
    );
    await client.query(
      `UPDATE "SavingsVault" SET "balanceKobo" = $1, "updatedAt" = $2 WHERE "id" = $3`,
      [nextVaultBal, now, vault.id]
    );

    const tx: WalletTransactionRecord = {
      id: `tx_${randomBytes(6).toString("hex")}`,
      walletId: acc.id,
      reference: makeRef("VLT"),
      idempotencyKey: params.idempotencyKey,
      type: "VAULT_LOCK",
      status: "COMPLETED",
      amountKobo: params.amountKobo,
      feeKobo: 0,
      counterpartyName: vault.name,
      narration: `Locked funds in ${vault.name}`,
      budgetCategory: "Other",
      createdAt: now,
    };

    await insertTransaction(client, tx);
    await insertDoubleEntry(
      client,
      tx,
      acc.id,
      `wallet:${acc.id}`,
      `vault:${vault.id}`,
      params.amountKobo,
      acc.balanceKobo
    );

    return { snapshot: await loadSnapshot(client, acc), transaction: tx, idempotentReplay: false };
  }, poolOverride);
}

export async function pgWithdrawSavingsVault(
  params: {
    userId: string;
    holderName?: string;
    vaultId: string;
    amountKobo: number;
    pin: string;
    idempotencyKey: string;
  },
  provider: BankingProviderAdapter,
  poolOverride?: PgPoolLike
) {
  return withPgTransaction(async (client) => {
    const acc = await ensureWalletLocked(client, params.userId, params.holderName || "Atlas Scholar", provider);
    const existingTx = await client.query<TxRow>(
      `SELECT * FROM "BankTransaction" WHERE "idempotencyKey" = $1`,
      [params.idempotencyKey]
    );
    if (existingTx.rows[0]) {
      return {
        snapshot: await loadSnapshot(client, acc),
        transaction: mapTxRow(existingTx.rows[0]),
        idempotentReplay: true,
      };
    }

    await assertValidPinPg(client, acc, params.pin);

    const vaultRes = await client.query<VaultRow>(
      `SELECT * FROM "SavingsVault" WHERE "id" = $1 AND "walletId" = $2 FOR UPDATE`,
      [params.vaultId, acc.id]
    );
    if (!vaultRes.rows[0]) {
      throw new BankingError("Target savings vault not found.", 404, "VAULT_NOT_FOUND");
    }
    const vault = mapVaultRow(vaultRes.rows[0]);

    if (vault.lockedUntil && new Date(vault.lockedUntil).getTime() > Date.now()) {
      const unlockDate = new Date(vault.lockedUntil).toLocaleDateString("en-NG", {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
      throw new BankingError(
        `This vault is locked until ${unlockDate} to protect your savings goal.`,
        403,
        "VAULT_LOCKED"
      );
    }

    if (vault.balanceKobo < params.amountKobo) {
      throw new BankingError("Requested amount exceeds vault balance.", 400, "INSUFFICIENT_VAULT_FUNDS");
    }

    const now = new Date().toISOString();
    acc.balanceKobo += params.amountKobo;
    const nextVaultBal = vault.balanceKobo - params.amountKobo;

    await client.query(
      `UPDATE "WalletAccount" SET "balanceKobo" = $1, "updatedAt" = $2 WHERE "id" = $3`,
      [acc.balanceKobo, now, acc.id]
    );
    await client.query(
      `UPDATE "SavingsVault" SET "balanceKobo" = $1, "updatedAt" = $2 WHERE "id" = $3`,
      [nextVaultBal, now, vault.id]
    );

    const tx: WalletTransactionRecord = {
      id: `tx_${randomBytes(6).toString("hex")}`,
      walletId: acc.id,
      reference: makeRef("UNL"),
      idempotencyKey: params.idempotencyKey,
      type: "VAULT_UNLOCK",
      status: "COMPLETED",
      amountKobo: params.amountKobo,
      feeKobo: 0,
      counterpartyName: vault.name,
      narration: `Withdrew savings from ${vault.name}`,
      budgetCategory: "Other",
      createdAt: now,
    };

    await insertTransaction(client, tx);
    await insertDoubleEntry(
      client,
      tx,
      acc.id,
      `vault:${vault.id}`,
      `wallet:${acc.id}`,
      params.amountKobo,
      acc.balanceKobo
    );

    return { snapshot: await loadSnapshot(client, acc), transaction: tx, idempotentReplay: false };
  }, poolOverride);
}

export async function pgUpgradeKycTier(
  params: {
    userId: string;
    holderName?: string;
    idType: "BVN" | "NIN";
    idNumber: string;
  },
  provider: BankingProviderAdapter,
  poolOverride?: PgPoolLike
): Promise<WalletSnapshot> {
  const check = await provider.verifyIdentity(params.idType, params.idNumber);
  if (!check.verified) {
    throw new BankingError(
      `Unable to verify ${params.idType}. Check the 11-digit number.`,
      400,
      "KYC_FAILED"
    );
  }

  return withPgTransaction(async (client) => {
    const acc = await ensureWalletLocked(client, params.userId, params.holderName || "Atlas Scholar", provider);
    if (params.idType === "BVN") {
      acc.bvnVerified = true;
      acc.bvnLast4 = check.last4;
    } else {
      acc.ninVerified = true;
      acc.ninLast4 = check.last4;
    }

    acc.kycTier =
      acc.bvnVerified && acc.ninVerified
        ? "TIER_3"
        : acc.bvnVerified || acc.ninVerified
          ? "TIER_2"
          : "TIER_1";

    await client.query(
      `UPDATE "WalletAccount"
       SET "bvnVerified" = $1, "bvnLast4" = $2, "ninVerified" = $3, "ninLast4" = $4, "kycTier" = $5, "updatedAt" = NOW()
       WHERE "id" = $6`,
      [
        acc.bvnVerified,
        acc.bvnLast4 ?? null,
        acc.ninVerified,
        acc.ninLast4 ?? null,
        acc.kycTier,
        acc.id,
      ]
    );

    return loadSnapshot(client, acc);
  }, poolOverride);
}
