import type { BillCategory, NigerianBank } from "./types.ts";

export const NIGERIAN_BANKS: NigerianBank[] = [
  { code: "058", name: "Guaranty Trust Bank (GTBank)", shortName: "GTBank" },
  { code: "044", name: "Access Bank Plc", shortName: "Access" },
  { code: "057", name: "Zenith Bank Plc", shortName: "Zenith" },
  { code: "033", name: "United Bank for Africa (UBA)", shortName: "UBA" },
  { code: "011", name: "First Bank of Nigeria", shortName: "FirstBank" },
  { code: "090267", name: "Kuda Microfinance Bank", shortName: "Kuda" },
  { code: "090405", name: "Moniepoint MFB", shortName: "Moniepoint" },
  { code: "090004", name: "OPay Digital Services", shortName: "OPay" },
  { code: "100033", name: "PalmPay Limited", shortName: "PalmPay" },
  { code: "035", name: "Wema Bank (ALAT)", shortName: "Wema/ALAT" },
  { code: "070", name: "Fidelity Bank Plc", shortName: "Fidelity" },
  { code: "221", name: "Stanbic IBTC Bank", shortName: "Stanbic IBTC" },
];

export const BILL_PROVIDERS: Record<BillCategory, string[]> = {
  AIRTIME: ["MTN Nigeria", "Airtel Nigeria", "Globacom (Glo)", "9mobile"],
  DATA: ["MTN SME Data", "Airtel Data", "Glo Data", "9mobile Data"],
  ELECTRICITY: ["IKEDC Prepaid", "EKEDC Prepaid", "AEDC Prepaid", "IBEDC Prepaid"],
  CABLE: ["DStv", "GOtv", "StarTimes"],
};

export interface VirtualNubanResult {
  accountNumber: string;
  bankName: string;
  bankCode: string;
  providerAccountRef?: string;
}

export interface NameEnquiryResult {
  accountNumber: string;
  bankCode: string;
  bankName: string;
  accountName: string;
  verified: boolean;
}

export interface NipTransferResult {
  providerRef: string;
  status: "COMPLETED" | "PENDING";
  feeKobo: number;
}

export interface BillFulfillmentResult {
  providerRef: string;
  status: "COMPLETED";
  feeKobo: number;
  token?: string;
}

export interface KycCheckResult {
  verified: boolean;
  last4: string;
  providerRef: string;
  matchedName?: string;
}

/**
 * Provider-agnostic async Nigerian BaaS adapter interface.
 * Supports SandboxBaasAdapter (zero-config dev/test) as well as live Anchor & Bloc adapters.
 */
export interface BankingProviderAdapter {
  readonly providerName: "sandbox" | "monnify" | "anchor" | "bloc" | "safehaven";
  issueVirtualNuban(userId: string, holderName?: string): Promise<VirtualNubanResult>;
  resolveAccountName(bankCode: string, accountNumber: string): Promise<NameEnquiryResult | null>;
  executeNipTransfer(params: {
    bankCode: string;
    accountNumber: string;
    amountKobo: number;
    reference: string;
    recipientName?: string;
    narration?: string;
  }): Promise<NipTransferResult>;
  fulfillBillPayment(params: {
    category: BillCategory;
    provider: string;
    customerRef: string;
    amountKobo: number;
    reference: string;
  }): Promise<BillFulfillmentResult>;
  verifyIdentity(idType: "BVN" | "NIN", idNumber: string): Promise<KycCheckResult>;
}

const SAMPLE_FIRST_NAMES = [
  "Chinedu",
  "Amina",
  "Tunde",
  "Zainab",
  "Ifeanyi",
  "Folake",
  "Sadiq",
  "Ngozi",
  "Babatunde",
  "Kemi",
];

const SAMPLE_LAST_NAMES = [
  "Okafor",
  "Bello",
  "Adeyemi",
  "Ibrahim",
  "Eze",
  "Balogun",
  "Musa",
  "Nwosu",
  "Akinola",
  "Olawale",
];

function deterministicHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

/**
 * CBN NIP transfer fee schedule:
 * <= ₦5,000 -> ₦10 | <= ₦50,000 -> ₦25 | > ₦50,000 -> ₦50
 */
export function calculateNipFeeKobo(amountKobo: number): number {
  if (amountKobo <= 5_000 * 100) return 10 * 100;
  if (amountKobo <= 50_000 * 100) return 25 * 100;
  return 50 * 100;
}

export class SandboxBaasAdapter implements BankingProviderAdapter {
  readonly providerName = "sandbox" as const;

  async issueVirtualNuban(userId: string): Promise<VirtualNubanResult> {
    const h = deterministicHash(`atlas_nuban_${userId}`);
    const tail = String(h).padStart(8, "0").slice(-8);
    return {
      accountNumber: `90${tail}`,
      bankName: "AtlasLearn Sandbox MFB",
      bankCode: "090999",
      providerAccountRef: `SBX-ACCT-${tail}`,
    };
  }

  async resolveAccountName(bankCode: string, accountNumber: string): Promise<NameEnquiryResult | null> {
    const bank = NIGERIAN_BANKS.find((b) => b.code === bankCode);
    if (!bank || !/^\d{10}$/.test(accountNumber)) return null;

    const h = deterministicHash(`${bankCode}:${accountNumber}`);
    const first = SAMPLE_FIRST_NAMES[h % SAMPLE_FIRST_NAMES.length];
    const last = SAMPLE_LAST_NAMES[Math.floor(h / 10) % SAMPLE_LAST_NAMES.length];

    return {
      accountNumber,
      bankCode: bank.code,
      bankName: bank.name,
      accountName: `${first.toUpperCase()} ${last.toUpperCase()}`,
      verified: true,
    };
  }

  async executeNipTransfer(params: {
    bankCode: string;
    accountNumber: string;
    amountKobo: number;
    reference: string;
  }): Promise<NipTransferResult> {
    return {
      providerRef: `NIP-SBX-${params.reference}`,
      status: "COMPLETED",
      feeKobo: calculateNipFeeKobo(params.amountKobo),
    };
  }

  async fulfillBillPayment(params: {
    category: BillCategory;
    provider: string;
    customerRef: string;
    amountKobo: number;
    reference: string;
  }): Promise<BillFulfillmentResult> {
    const feeKobo = params.category === "ELECTRICITY" || params.category === "CABLE" ? 100 * 100 : 0;
    let token: string | undefined;

    if (params.category === "ELECTRICITY") {
      // Realistic 20-digit STS prepaid electricity token formatted in 4-digit groups
      const h1 = String(deterministicHash(`${params.reference}_1`)).padStart(10, "7").slice(-10);
      const h2 = String(deterministicHash(`${params.reference}_2`)).padStart(10, "3").slice(-10);
      const digits = `${h1}${h2}`;
      token = `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8, 12)}-${digits.slice(12, 16)}-${digits.slice(16, 20)}`;
    }

    return {
      providerRef: `VTP-SBX-${params.reference}`,
      status: "COMPLETED",
      feeKobo,
      token,
    };
  }

  async verifyIdentity(idType: "BVN" | "NIN", idNumber: string): Promise<KycCheckResult> {
    return {
      verified: /^\d{11}$/.test(idNumber),
      last4: idNumber.slice(-4),
      providerRef: `DOJAH-SBX-${idType}-${Date.now()}`,
    };
  }
}

export const sandboxBankingProvider = new SandboxBaasAdapter();
export const bankingProvider: BankingProviderAdapter = sandboxBankingProvider;
