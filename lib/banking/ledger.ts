import { randomBytes } from "node:crypto";
import { analyzeScamOffline } from "../offline-engine.ts";
import { BankingError } from "./errors.ts";
import { NIGERIAN_BANKS } from "./baas-adapter.ts";
import { getBankingProvider } from "./providers/factory.ts";
import {
  isPostgresEnabled,
  pgCreateSavingsVault,
  pgDepositByAccountNumber,
  pgDepositToWallet,
  pgExecuteTransfer,
  pgFundSavingsVault,
  pgGetOrCreateWallet,
  pgPayBill,
  pgReconcileTransferWebhook,
  pgSetWalletPin,
  pgUpgradeKycTier,
  pgWithdrawSavingsVault,
} from "./pg-ledger.ts";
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
  type LedgerEntryRecord,
  type PublicWalletAccount,
  type SavingsVaultRecord,
  type WalletAccountRecord,
  type WalletSnapshot,
  type WalletTransactionRecord,
} from "./types.ts";

export { BankingError };

interface UserLedgerState {
  account: WalletAccountRecord;
  transactions: WalletTransactionRecord[];
  ledgerEntries: LedgerEntryRecord[];
  vaults: SavingsVaultRecord[];
  idempotencyIndex: Map<string, WalletTransactionRecord>;
}

const globalStore = globalThis as typeof globalThis & {
  __atlasLearnBankingStore?: Map<string, UserLedgerState>;
};

function getStore(): Map<string, UserLedgerState> {
  if (!globalStore.__atlasLearnBankingStore) {
    globalStore.__atlasLearnBankingStore = new Map<string, UserLedgerState>();
  }
  return globalStore.__atlasLearnBankingStore;
}

function makeRef(prefix: string): string {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${randomBytes(3)
    .toString("hex")
    .toUpperCase()}`;
}

function todayIsoPrefix(): string {
  return new Date().toISOString().slice(0, 10);
}

function inferBudgetCategory(
  type: WalletTransactionRecord["type"],
  narration: string,
  billCategory?: BillCategory
): WalletTransactionRecord["budgetCategory"] {
  if (billCategory === "AIRTIME" || billCategory === "DATA" || billCategory === "ELECTRICITY") {
    return "Utilities";
  }
  if (billCategory === "CABLE") {
    return "Entertainment";
  }
  if (type === "VAULT_LOCK" || type === "VAULT_UNLOCK" || type === "DEPOSIT") {
    return "Other";
  }
  const lower = narration.toLowerCase();
  if (/food|lunch|dinner|chicken|grocery|restaurant|supermarket|shoprite/.test(lower)) return "Food";
  if (/uber|bolt|fuel|transport|bus|ride|flight/.test(lower)) return "Transport";
  if (/rent|hostel|estate|landlord|house/.test(lower)) return "Housing";
  if (/nepa|electric|airtime|data|wifi|bill|utility/.test(lower)) return "Utilities";
  if (/netflix|cinema|game|dstv|gotv|party|shopping/.test(lower)) return "Entertainment";
  return "Other";
}

function calculateDailyOutflowKobo(state: UserLedgerState): number {
  const today = todayIsoPrefix();
  return state.transactions
    .filter(
      (tx) =>
        tx.createdAt.startsWith(today) &&
        (tx.type === "TRANSFER_OUT" || tx.type === "BILL_PAYMENT") &&
        tx.status !== "REVERSED"
    )
    .reduce((sum, tx) => sum + tx.amountKobo + tx.feeKobo, 0);
}

function toPublicAccount(state: UserLedgerState): PublicWalletAccount {
  const { pinHash, pinSalt, ...rest } = state.account;
  const policy = KYC_TIER_POLICIES[state.account.kycTier];
  const totalVaultBalanceKobo = state.vaults.reduce((s, v) => s + v.balanceKobo, 0);

  return {
    ...rest,
    hasPin: Boolean(pinHash && pinSalt),
    dailyOutflowUsedKobo: calculateDailyOutflowKobo(state),
    dailyOutflowLimitKobo: policy.dailyOutflowLimitKobo,
    maxBalanceKobo: policy.maxBalanceKobo,
    totalVaultBalanceKobo,
  };
}

function buildSnapshot(state: UserLedgerState): WalletSnapshot {
  let totalDebitsKobo = 0;
  let totalCreditsKobo = 0;
  for (const entry of state.ledgerEntries) {
    if (entry.direction === "DEBIT") totalDebitsKobo += entry.amountKobo;
    else totalCreditsKobo += entry.amountKobo;
  }

  return {
    account: toPublicAccount(state),
    transactions: [...state.transactions].slice(0, 50),
    ledgerEntries: [...state.ledgerEntries].slice(0, 100),
    vaults: [...state.vaults],
    ledgerBalanced: totalDebitsKobo === totalCreditsKobo,
    totalDebitsKobo,
    totalCreditsKobo,
  };
}

function appendDoubleEntry(
  state: UserLedgerState,
  tx: WalletTransactionRecord,
  debitAccount: string,
  creditAccount: string,
  amountKobo: number,
  walletBalanceAfterKobo?: number
) {
  const now = tx.createdAt;
  const debitEntry: LedgerEntryRecord = {
    id: `le_${randomBytes(5).toString("hex")}`,
    transactionId: tx.id,
    reference: tx.reference,
    ledgerAccount: debitAccount,
    direction: "DEBIT",
    amountKobo,
    balanceAfterKobo: debitAccount.startsWith("wallet:") ? walletBalanceAfterKobo : undefined,
    createdAt: now,
  };
  const creditEntry: LedgerEntryRecord = {
    id: `le_${randomBytes(5).toString("hex")}`,
    transactionId: tx.id,
    reference: tx.reference,
    ledgerAccount: creditAccount,
    direction: "CREDIT",
    amountKobo,
    balanceAfterKobo: creditAccount.startsWith("wallet:") ? walletBalanceAfterKobo : undefined,
    createdAt: now,
  };

  state.ledgerEntries.unshift(creditEntry, debitEntry);
}

function assertValidPin(state: UserLedgerState, pin: string): void {
  const acc = state.account;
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
    acc.failedPinAttempts += 1;
    if (acc.failedPinAttempts >= MAX_PIN_ATTEMPTS) {
      acc.pinLockedUntil = new Date(Date.now() + PIN_LOCKOUT_MS).toISOString();
      acc.failedPinAttempts = 0;
      throw new BankingError(
        "Too many incorrect PIN attempts. Wallet outgoing transfers locked for 15 minutes.",
        423,
        "PIN_LOCKED"
      );
    }
    const remaining = MAX_PIN_ATTEMPTS - acc.failedPinAttempts;
    throw new BankingError(
      `Incorrect transaction PIN. ${remaining} attempt(s) remaining.`,
      401,
      "INVALID_PIN"
    );
  }

  acc.failedPinAttempts = 0;
  acc.pinLockedUntil = null;
}

function assertDailyLimit(state: UserLedgerState, totalDebitKobo: number): void {
  const policy = KYC_TIER_POLICIES[state.account.kycTier];
  const used = calculateDailyOutflowKobo(state);
  if (used + totalDebitKobo > policy.dailyOutflowLimitKobo) {
    throw new BankingError(
      `Exceeds ${policy.label} daily outflow limit of ₦${(
        policy.dailyOutflowLimitKobo / 100
      ).toLocaleString()}. Upgrade KYC tier to increase your limit.`,
      403,
      "DAILY_LIMIT_EXCEEDED"
    );
  }
}

function applyDepositInMemory(
  state: UserLedgerState,
  params: {
    amountKobo: number;
    senderName: string;
    senderBank?: string;
    narration: string;
    idempotencyKey: string;
  }
): { snapshot: WalletSnapshot; transaction: WalletTransactionRecord; idempotentReplay: boolean } {
  const existing = state.idempotencyIndex.get(params.idempotencyKey);
  if (existing) {
    return { snapshot: buildSnapshot(state), transaction: existing, idempotentReplay: true };
  }

  const policy = KYC_TIER_POLICIES[state.account.kycTier];
  if (
    policy.maxBalanceKobo !== null &&
    state.account.balanceKobo + params.amountKobo > policy.maxBalanceKobo
  ) {
    throw new BankingError(
      `Deposit exceeds ${policy.label} maximum wallet balance of ₦${(
        policy.maxBalanceKobo / 100
      ).toLocaleString()}. Verify BVN/NIN to raise your limit.`,
      403,
      "MAX_BALANCE_EXCEEDED"
    );
  }

  const now = new Date().toISOString();
  state.account.balanceKobo += params.amountKobo;
  state.account.updatedAt = now;

  const tx: WalletTransactionRecord = {
    id: `tx_${randomBytes(6).toString("hex")}`,
    walletId: state.account.id,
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

  state.transactions.unshift(tx);
  state.idempotencyIndex.set(tx.idempotencyKey, tx);
  appendDoubleEntry(
    state,
    tx,
    "clearing:deposit",
    `wallet:${state.account.id}`,
    params.amountKobo,
    state.account.balanceKobo
  );

  // Optional auto-save rule: route configured % into first vault with autoSavePct > 0
  const autoVault = state.vaults.find((v) => v.autoSavePct > 0);
  if (autoVault) {
    const autoAmountKobo = Math.floor((params.amountKobo * autoVault.autoSavePct) / 100);
    if (autoAmountKobo > 0 && state.account.balanceKobo >= autoAmountKobo) {
      state.account.balanceKobo -= autoAmountKobo;
      autoVault.balanceKobo += autoAmountKobo;
      const autoTx: WalletTransactionRecord = {
        id: `tx_${randomBytes(6).toString("hex")}`,
        walletId: state.account.id,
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
      state.transactions.unshift(autoTx);
      state.idempotencyIndex.set(autoTx.idempotencyKey, autoTx);
      appendDoubleEntry(
        state,
        autoTx,
        `wallet:${state.account.id}`,
        `vault:${autoVault.id}`,
        autoAmountKobo,
        state.account.balanceKobo
      );
    }
  }

  return { snapshot: buildSnapshot(state), transaction: tx, idempotentReplay: false };
}

export async function getOrCreateWallet(
  userId: string,
  holderName: string = "Atlas Scholar"
): Promise<WalletSnapshot> {
  const provider = getBankingProvider();
  if (isPostgresEnabled()) {
    return pgGetOrCreateWallet(userId, holderName, provider);
  }

  const store = getStore();
  let state = store.get(userId);

  if (!state) {
    const nuban = await provider.issueVirtualNuban(userId, holderName);
    const now = new Date().toISOString();
    const walletId = `wal_${randomBytes(6).toString("hex")}`;

    const account: WalletAccountRecord = {
      id: walletId,
      userId,
      holderName: holderName.trim() || "Atlas Scholar",
      accountNumber: nuban.accountNumber,
      bankName: nuban.bankName,
      bankCode: nuban.bankCode,
      currency: "NGN",
      balanceKobo: 0,
      kycTier: "TIER_1",
      bvnVerified: false,
      ninVerified: false,
      failedPinAttempts: 0,
      pinLockedUntil: null,
      provider: provider.providerName,
      createdAt: now,
      updatedAt: now,
    };

    state = {
      account,
      transactions: [],
      ledgerEntries: [],
      vaults: [],
      idempotencyIndex: new Map<string, WalletTransactionRecord>(),
    };

    // Seed initial sandbox welcome deposit (₦50,000) ONLY in sandbox mode
    if (provider.providerName === "sandbox") {
      const seedAmountKobo = 50_000 * 100;
      account.balanceKobo = seedAmountKobo;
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
      state.transactions.unshift(seedTx);
      state.idempotencyIndex.set(seedTx.idempotencyKey, seedTx);
      appendDoubleEntry(
        state,
        seedTx,
        "clearing:deposit",
        `wallet:${walletId}`,
        seedAmountKobo,
        account.balanceKobo
      );
    }

    store.set(userId, state);
  }

  return buildSnapshot(state);
}

export async function setWalletPin(
  userId: string,
  pin: string,
  currentPin?: string,
  holderName: string = "Atlas Scholar"
): Promise<WalletSnapshot> {
  const provider = getBankingProvider();
  if (isPostgresEnabled()) {
    return pgSetWalletPin(userId, pin, currentPin, holderName, provider);
  }

  await getOrCreateWallet(userId, holderName);
  const state = getStore().get(userId)!;

  if (isWeakPin(pin)) {
    throw new BankingError(
      "PIN is too easy to guess (e.g. 0000, 1234, 1111). Choose a stronger 4-digit PIN.",
      400,
      "WEAK_PIN"
    );
  }

  if (state.account.pinHash && state.account.pinSalt) {
    if (!currentPin) {
      throw new BankingError("Current PIN is required to change your PIN.", 400, "CURRENT_PIN_REQUIRED");
    }
    assertValidPin(state, currentPin);
  }

  const { hash, salt } = hashTransactionPin(pin);
  state.account.pinHash = hash;
  state.account.pinSalt = salt;
  state.account.failedPinAttempts = 0;
  state.account.pinLockedUntil = null;
  state.account.updatedAt = new Date().toISOString();

  return buildSnapshot(state);
}

export async function depositToWallet(params: {
  userId: string;
  holderName?: string;
  amountKobo: number;
  senderName: string;
  narration: string;
  idempotencyKey: string;
}): Promise<{ snapshot: WalletSnapshot; transaction: WalletTransactionRecord; idempotentReplay: boolean }> {
  const provider = getBankingProvider();
  if (isPostgresEnabled()) {
    return pgDepositToWallet(params, provider);
  }

  await getOrCreateWallet(params.userId, params.holderName);
  const state = getStore().get(params.userId)!;
  return applyDepositInMemory(state, params);
}

/**
 * Credits a user's wallet by their 10-digit Virtual NUBAN when an inbound
 * BaaS webhook (`deposit.settled` / `account.credited`) arrives.
 */
export async function depositByAccountNumber(params: {
  accountNumber: string;
  amountKobo: number;
  senderName: string;
  senderBank?: string;
  narration: string;
  idempotencyKey: string;
}): Promise<{ snapshot: WalletSnapshot; transaction: WalletTransactionRecord; idempotentReplay: boolean }> {
  if (isPostgresEnabled()) {
    return pgDepositByAccountNumber(params);
  }

  const store = getStore();
  for (const state of store.values()) {
    if (state.account.accountNumber === params.accountNumber) {
      return applyDepositInMemory(state, params);
    }
  }

  throw new BankingError(
    `No wallet found for virtual NUBAN ${params.accountNumber}.`,
    404,
    "WALLET_NOT_FOUND"
  );
}

export async function executeTransfer(params: {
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
}): Promise<{ snapshot: WalletSnapshot; transaction: WalletTransactionRecord; idempotentReplay: boolean }> {
  const provider = getBankingProvider();
  if (isPostgresEnabled()) {
    return pgExecuteTransfer(params, provider);
  }

  await getOrCreateWallet(params.userId, params.holderName);
  const state = getStore().get(params.userId)!;

  const existing = state.idempotencyIndex.get(params.idempotencyKey);
  if (existing) {
    return { snapshot: buildSnapshot(state), transaction: existing, idempotentReplay: true };
  }

  const bank = NIGERIAN_BANKS.find((b) => b.code === params.bankCode);
  if (!bank) {
    throw new BankingError("Unsupported destination bank code.", 400, "INVALID_BANK");
  }

  // Pre-Transfer Scam Shield check before debiting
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

  assertValidPin(state, params.pin);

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
  assertDailyLimit(state, totalDebitKobo);

  if (state.account.balanceKobo < totalDebitKobo) {
    throw new BankingError(
      `Insufficient wallet balance. Required ₦${(totalDebitKobo / 100).toLocaleString()} (including ₦${(
        nipResult.feeKobo / 100
      ).toLocaleString()} NIP fee).`,
      400,
      "INSUFFICIENT_FUNDS"
    );
  }

  const now = new Date().toISOString();
  state.account.balanceKobo -= totalDebitKobo;
  state.account.updatedAt = now;

  const tx: WalletTransactionRecord = {
    id: `tx_${randomBytes(6).toString("hex")}`,
    walletId: state.account.id,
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

  state.transactions.unshift(tx);
  state.idempotencyIndex.set(tx.idempotencyKey, tx);

  // Double-entry: principal to NIP clearing + fee to fee revenue account
  appendDoubleEntry(
    state,
    tx,
    `wallet:${state.account.id}`,
    "clearing:nip",
    params.amountKobo,
    state.account.balanceKobo + nipResult.feeKobo
  );
  if (nipResult.feeKobo > 0) {
    appendDoubleEntry(
      state,
      tx,
      `wallet:${state.account.id}`,
      "revenue:nip_fees",
      nipResult.feeKobo,
      state.account.balanceKobo
    );
  }

  return { snapshot: buildSnapshot(state), transaction: tx, idempotentReplay: false };
}

/**
 * Reconciles async NIP transfer settlement or reversal callbacks from BaaS webhooks.
 */
export async function reconcileTransferWebhook(params: {
  reference: string;
  outcome: "COMPLETED" | "REVERSED";
  reason?: string;
}): Promise<{ updated: boolean; idempotentReplay: boolean; status: WalletTransactionRecord["status"] }> {
  if (isPostgresEnabled()) {
    return pgReconcileTransferWebhook(params);
  }

  const store = getStore();
  for (const state of store.values()) {
    const tx = state.transactions.find((t) => t.reference === params.reference);
    if (!tx) continue;

    if (tx.status === params.outcome) {
      return { updated: false, idempotentReplay: true, status: tx.status };
    }

    if (params.outcome === "COMPLETED") {
      tx.status = "COMPLETED";
      return { updated: true, idempotentReplay: false, status: "COMPLETED" };
    }

    // Reversal: credit principal + fee back with balanced double-entry rows
    const refundTotal = tx.amountKobo + tx.feeKobo;
    state.account.balanceKobo += refundTotal;
    state.account.updatedAt = new Date().toISOString();
    tx.status = "REVERSED";

    const revTx: WalletTransactionRecord = {
      id: `tx_${randomBytes(6).toString("hex")}`,
      walletId: state.account.id,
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
    state.transactions.unshift(revTx);
    state.idempotencyIndex.set(revTx.idempotencyKey, revTx);

    appendDoubleEntry(
      state,
      revTx,
      "clearing:nip",
      `wallet:${state.account.id}`,
      tx.amountKobo,
      state.account.balanceKobo - tx.feeKobo
    );
    if (tx.feeKobo > 0) {
      appendDoubleEntry(
        state,
        revTx,
        "revenue:nip_fees",
        `wallet:${state.account.id}`,
        tx.feeKobo,
        state.account.balanceKobo
      );
    }

    return { updated: true, idempotentReplay: false, status: "REVERSED" };
  }

  throw new BankingError(`Transfer reference ${params.reference} not found.`, 404, "TX_NOT_FOUND");
}

export async function payBill(params: {
  userId: string;
  holderName?: string;
  category: BillCategory;
  provider: string;
  customerRef: string;
  planName?: string;
  amountKobo: number;
  pin: string;
  idempotencyKey: string;
}): Promise<{ snapshot: WalletSnapshot; transaction: WalletTransactionRecord; idempotentReplay: boolean }> {
  const provider = getBankingProvider();
  if (isPostgresEnabled()) {
    return pgPayBill(params, provider);
  }

  await getOrCreateWallet(params.userId, params.holderName);
  const state = getStore().get(params.userId)!;

  const existing = state.idempotencyIndex.get(params.idempotencyKey);
  if (existing) {
    return { snapshot: buildSnapshot(state), transaction: existing, idempotentReplay: true };
  }

  assertValidPin(state, params.pin);

  const reference = makeRef("BILL");
  const result = await provider.fulfillBillPayment({
    category: params.category,
    provider: params.provider,
    customerRef: params.customerRef,
    amountKobo: params.amountKobo,
    reference,
  });

  const totalDebitKobo = params.amountKobo + result.feeKobo;
  assertDailyLimit(state, totalDebitKobo);

  if (state.account.balanceKobo < totalDebitKobo) {
    throw new BankingError(
      `Insufficient wallet balance for bill payment (₦${(totalDebitKobo / 100).toLocaleString()} required).`,
      400,
      "INSUFFICIENT_FUNDS"
    );
  }

  const now = new Date().toISOString();
  state.account.balanceKobo -= totalDebitKobo;
  state.account.updatedAt = now;

  const narration = params.planName
    ? `${params.provider} ${params.planName} (${params.customerRef})`
    : `${params.provider} ${params.category} (${params.customerRef})`;

  const tx: WalletTransactionRecord = {
    id: `tx_${randomBytes(6).toString("hex")}`,
    walletId: state.account.id,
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

  state.transactions.unshift(tx);
  state.idempotencyIndex.set(tx.idempotencyKey, tx);

  appendDoubleEntry(
    state,
    tx,
    `wallet:${state.account.id}`,
    "clearing:bills",
    params.amountKobo,
    state.account.balanceKobo + result.feeKobo
  );
  if (result.feeKobo > 0) {
    appendDoubleEntry(
      state,
      tx,
      `wallet:${state.account.id}`,
      "revenue:bill_fees",
      result.feeKobo,
      state.account.balanceKobo
    );
  }

  return { snapshot: buildSnapshot(state), transaction: tx, idempotentReplay: false };
}

export async function createSavingsVault(params: {
  userId: string;
  holderName?: string;
  name: string;
  targetKobo: number;
  lockDays: number;
  autoSavePct: number;
}): Promise<{ snapshot: WalletSnapshot; vault: SavingsVaultRecord }> {
  const provider = getBankingProvider();
  if (isPostgresEnabled()) {
    return pgCreateSavingsVault(params, provider);
  }

  await getOrCreateWallet(params.userId, params.holderName);
  const state = getStore().get(params.userId)!;

  const now = new Date();
  const lockedUntil =
    params.lockDays > 0
      ? new Date(now.getTime() + params.lockDays * 24 * 60 * 60 * 1000).toISOString()
      : null;

  const vault: SavingsVaultRecord = {
    id: `vlt_${randomBytes(5).toString("hex")}`,
    walletId: state.account.id,
    name: params.name,
    targetKobo: params.targetKobo,
    balanceKobo: 0,
    lockedUntil,
    autoSavePct: params.autoSavePct,
    createdAt: now.toISOString(),
  };

  state.vaults.unshift(vault);
  return { snapshot: buildSnapshot(state), vault };
}

export async function fundSavingsVault(params: {
  userId: string;
  holderName?: string;
  vaultId: string;
  amountKobo: number;
  pin: string;
  idempotencyKey: string;
}): Promise<{ snapshot: WalletSnapshot; transaction: WalletTransactionRecord; idempotentReplay: boolean }> {
  const provider = getBankingProvider();
  if (isPostgresEnabled()) {
    return pgFundSavingsVault(params, provider);
  }

  await getOrCreateWallet(params.userId, params.holderName);
  const state = getStore().get(params.userId)!;

  const existing = state.idempotencyIndex.get(params.idempotencyKey);
  if (existing) {
    return { snapshot: buildSnapshot(state), transaction: existing, idempotentReplay: true };
  }

  assertValidPin(state, params.pin);

  const vault = state.vaults.find((v) => v.id === params.vaultId);
  if (!vault) {
    throw new BankingError("Target savings vault not found.", 404, "VAULT_NOT_FOUND");
  }

  if (state.account.balanceKobo < params.amountKobo) {
    throw new BankingError("Insufficient wallet balance to fund this vault.", 400, "INSUFFICIENT_FUNDS");
  }

  const now = new Date().toISOString();
  state.account.balanceKobo -= params.amountKobo;
  vault.balanceKobo += params.amountKobo;
  state.account.updatedAt = now;

  const tx: WalletTransactionRecord = {
    id: `tx_${randomBytes(6).toString("hex")}`,
    walletId: state.account.id,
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

  state.transactions.unshift(tx);
  state.idempotencyIndex.set(tx.idempotencyKey, tx);
  appendDoubleEntry(
    state,
    tx,
    `wallet:${state.account.id}`,
    `vault:${vault.id}`,
    params.amountKobo,
    state.account.balanceKobo
  );

  return { snapshot: buildSnapshot(state), transaction: tx, idempotentReplay: false };
}

export async function withdrawSavingsVault(params: {
  userId: string;
  holderName?: string;
  vaultId: string;
  amountKobo: number;
  pin: string;
  idempotencyKey: string;
}): Promise<{ snapshot: WalletSnapshot; transaction: WalletTransactionRecord; idempotentReplay: boolean }> {
  const provider = getBankingProvider();
  if (isPostgresEnabled()) {
    return pgWithdrawSavingsVault(params, provider);
  }

  await getOrCreateWallet(params.userId, params.holderName);
  const state = getStore().get(params.userId)!;

  const existing = state.idempotencyIndex.get(params.idempotencyKey);
  if (existing) {
    return { snapshot: buildSnapshot(state), transaction: existing, idempotentReplay: true };
  }

  assertValidPin(state, params.pin);

  const vault = state.vaults.find((v) => v.id === params.vaultId);
  if (!vault) {
    throw new BankingError("Target savings vault not found.", 404, "VAULT_NOT_FOUND");
  }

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
  vault.balanceKobo -= params.amountKobo;
  state.account.balanceKobo += params.amountKobo;
  state.account.updatedAt = now;

  const tx: WalletTransactionRecord = {
    id: `tx_${randomBytes(6).toString("hex")}`,
    walletId: state.account.id,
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

  state.transactions.unshift(tx);
  state.idempotencyIndex.set(tx.idempotencyKey, tx);
  appendDoubleEntry(
    state,
    tx,
    `vault:${vault.id}`,
    `wallet:${state.account.id}`,
    params.amountKobo,
    state.account.balanceKobo
  );

  return { snapshot: buildSnapshot(state), transaction: tx, idempotentReplay: false };
}

export async function upgradeKycTier(params: {
  userId: string;
  holderName?: string;
  idType: "BVN" | "NIN";
  idNumber: string;
}): Promise<WalletSnapshot> {
  const provider = getBankingProvider();
  if (isPostgresEnabled()) {
    return pgUpgradeKycTier(params, provider);
  }

  await getOrCreateWallet(params.userId, params.holderName);
  const state = getStore().get(params.userId)!;

  const check = await provider.verifyIdentity(params.idType, params.idNumber);
  if (!check.verified) {
    throw new BankingError(
      `Unable to verify ${params.idType}. Check the 11-digit number.`,
      400,
      "KYC_FAILED"
    );
  }

  if (params.idType === "BVN") {
    state.account.bvnVerified = true;
    state.account.bvnLast4 = check.last4;
  } else {
    state.account.ninVerified = true;
    state.account.ninLast4 = check.last4;
  }

  if (state.account.bvnVerified && state.account.ninVerified) {
    state.account.kycTier = "TIER_3";
  } else if (state.account.bvnVerified || state.account.ninVerified) {
    state.account.kycTier = "TIER_2";
  }

  state.account.updatedAt = new Date().toISOString();
  return buildSnapshot(state);
}

/**
 * Helper used in unit tests to reset isolated test wallets.
 */
export function resetWalletForTest(userId: string): void {
  getStore().delete(userId);
}
