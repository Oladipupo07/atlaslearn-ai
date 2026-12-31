export type KycTier = "TIER_1" | "TIER_2" | "TIER_3";

export type LedgerDirection = "DEBIT" | "CREDIT";

export type WalletTxType =
  | "DEPOSIT"
  | "TRANSFER_OUT"
  | "TRANSFER_IN"
  | "BILL_PAYMENT"
  | "VAULT_LOCK"
  | "VAULT_UNLOCK";

export type BillCategory = "AIRTIME" | "DATA" | "ELECTRICITY" | "CABLE";

export interface KycTierPolicy {
  tier: KycTier;
  label: string;
  dailyOutflowLimitKobo: number;
  maxBalanceKobo: number | null; // null = unlimited
  requirements: string;
}

/**
 * CBN-aligned Nigerian tiered KYC limits (stored in integer kobo).
 */
export const KYC_TIER_POLICIES: Record<KycTier, KycTierPolicy> = {
  TIER_1: {
    tier: "TIER_1",
    label: "Tier 1 (Starter)",
    dailyOutflowLimitKobo: 50_000 * 100, // ₦50,000 / day
    maxBalanceKobo: 300_000 * 100, // ₦300,000 max balance
    requirements: "Phone / Email profile",
  },
  TIER_2: {
    tier: "TIER_2",
    label: "Tier 2 (BVN Verified)",
    dailyOutflowLimitKobo: 200_000 * 100, // ₦200,000 / day
    maxBalanceKobo: 500_000 * 100, // ₦500,000 max balance
    requirements: "BVN verification",
  },
  TIER_3: {
    tier: "TIER_3",
    label: "Tier 3 (Full KYC)",
    dailyOutflowLimitKobo: 5_000_000 * 100, // ₦5,000,000 / day
    maxBalanceKobo: null, // Unlimited
    requirements: "BVN + NIN verification",
  },
};

export interface NigerianBank {
  code: string;
  name: string;
  shortName: string;
}

export interface WalletAccountRecord {
  id: string;
  userId: string;
  holderName: string;
  accountNumber: string; // 10-digit NUBAN
  bankName: string;
  bankCode: string;
  currency: "NGN";
  balanceKobo: number;
  kycTier: KycTier;
  bvnVerified: boolean;
  ninVerified: boolean;
  bvnLast4?: string;
  ninLast4?: string;
  pinHash?: string;
  pinSalt?: string;
  failedPinAttempts: number;
  pinLockedUntil?: string | null;
  provider: "sandbox" | "monnify" | "anchor" | "bloc" | "safehaven";
  createdAt: string;
  updatedAt: string;
}

export interface PublicWalletAccount
  extends Omit<WalletAccountRecord, "pinHash" | "pinSalt"> {
  hasPin: boolean;
  dailyOutflowUsedKobo: number;
  dailyOutflowLimitKobo: number;
  maxBalanceKobo: number | null;
  totalVaultBalanceKobo: number;
}

export interface WalletTransactionRecord {
  id: string;
  walletId: string;
  reference: string;
  idempotencyKey: string;
  type: WalletTxType;
  status: "COMPLETED" | "PENDING" | "FAILED" | "REVERSED";
  amountKobo: number;
  feeKobo: number;
  counterpartyName: string;
  counterpartyBank?: string;
  counterpartyAccount?: string;
  narration: string;
  budgetCategory: "Housing" | "Food" | "Transport" | "Entertainment" | "Utilities" | "Other";
  scamRiskLevel?: "Low" | "Medium" | "High";
  token?: string; // e.g., 20-digit prepaid electricity token
  createdAt: string;
}

export interface LedgerEntryRecord {
  id: string;
  transactionId: string;
  reference: string;
  ledgerAccount: string;
  direction: LedgerDirection;
  amountKobo: number;
  balanceAfterKobo?: number;
  createdAt: string;
}

export interface SavingsVaultRecord {
  id: string;
  walletId: string;
  name: string;
  targetKobo: number;
  balanceKobo: number;
  lockedUntil: string | null;
  autoSavePct: number;
  createdAt: string;
}

export interface WalletSnapshot {
  account: PublicWalletAccount;
  transactions: WalletTransactionRecord[];
  ledgerEntries: LedgerEntryRecord[];
  vaults: SavingsVaultRecord[];
  ledgerBalanced: boolean;
  totalDebitsKobo: number;
  totalCreditsKobo: number;
}

export function nairaToKobo(naira: number): number {
  return Math.round(naira * 100);
}

export function koboToNaira(kobo: number): number {
  return kobo / 100;
}

export function formatNairaFromKobo(kobo: number): string {
  const naira = kobo / 100;
  return `₦${naira.toLocaleString("en-NG", {
    minimumFractionDigits: naira % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}
