import { createHmac, timingSafeEqual } from "node:crypto";
import type { BillCategory } from "../types.ts";
import { BankingError } from "../errors.ts";
import {
  calculateNipFeeKobo,
  NIGERIAN_BANKS,
  type BankingProviderAdapter,
  type BillFulfillmentResult,
  type KycCheckResult,
  type NameEnquiryResult,
  type NipTransferResult,
  type VirtualNubanResult,
} from "../baas-adapter.ts";
import { VtpassBillsClient } from "./vtpass.ts";
import { DojahKycClient } from "./dojah.ts";

export interface BlocConfig {
  secretKey: string;
  baseUrl?: string;
  settlementAccountId?: string;
  fetchImpl?: typeof fetch;
  billsFallback?: (params: {
    category: BillCategory;
    provider: string;
    customerRef: string;
    amountKobo: number;
    reference: string;
  }) => Promise<BillFulfillmentResult>;
  kycFallback?: (idType: "BVN" | "NIN", idNumber: string) => Promise<KycCheckResult>;
}

/**
 * Live Bloc (blochq.io) Nigerian BaaS Adapter.
 * Handles Virtual NUBANs, NIP Name Enquiry, NIP Outbound Transfers,
 * HMAC-SHA256 webhooks, and delegates bills to VTpass & KYC to Dojah.
 */
export class BlocBaasAdapter implements BankingProviderAdapter {
  readonly providerName = "bloc" as const;
  private readonly secretKey: string;
  private readonly baseUrl: string;
  private readonly settlementAccountId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly vtpass: VtpassBillsClient | null;
  private readonly dojah: DojahKycClient | null;
  private readonly billsFallback?: BlocConfig["billsFallback"];
  private readonly kycFallback?: BlocConfig["kycFallback"];

  constructor(config: BlocConfig) {
    this.secretKey = config.secretKey;
    this.baseUrl = (config.baseUrl || process.env.BLOC_BASE_URL || "https://api.blochq.io/v1").replace(
      /\/$/,
      ""
    );
    this.settlementAccountId =
      config.settlementAccountId || process.env.BLOC_SETTLEMENT_ACCOUNT_ID?.trim() || "";
    this.fetchImpl = config.fetchImpl || fetch;
    this.vtpass = VtpassBillsClient.fromEnv(this.fetchImpl);
    this.dojah = DojahKycClient.fromEnv(this.fetchImpl);
    this.billsFallback = config.billsFallback;
    this.kycFallback = config.kycFallback;
  }

  private headers(): Record<string, string> {
    return {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${this.secretKey}`,
    };
  }

  async issueVirtualNuban(userId: string, holderName: string): Promise<VirtualNubanResult> {
    const res = await this.fetchImpl(`${this.baseUrl}/accounts/collections`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        preferred_bank: "Banc Corp",
        alias: holderName,
        collection_rules: { frequency: 0, amount: 0 },
        meta_data: { atlasUserId: userId },
      }),
    });

    const body = (await res.json().catch(() => ({}))) as {
      data?: {
        id?: string;
        account_number?: string;
        bank_name?: string;
        bank_code?: string;
      };
      message?: string;
    };

    if (!res.ok || !body.data?.account_number) {
      throw new BankingError(
        body.message || `Bloc virtual account provisioning failed (HTTP ${res.status}).`,
        502,
        "BAAS_PROVISION_ERROR"
      );
    }

    return {
      accountNumber: body.data.account_number,
      bankName: body.data.bank_name || "Banc Corp MFB (Bloc)",
      bankCode: body.data.bank_code || "090581",
      providerAccountRef: body.data.id,
    };
  }

  async resolveAccountName(bankCode: string, accountNumber: string): Promise<NameEnquiryResult | null> {
    if (!/^\d{10}$/.test(accountNumber)) return null;
    const bank = NIGERIAN_BANKS.find((b) => b.code === bankCode);

    const res = await this.fetchImpl(
      `${this.baseUrl}/banks/resolve?bank_code=${encodeURIComponent(bankCode)}&account_number=${encodeURIComponent(accountNumber)}`,
      {
        method: "GET",
        headers: this.headers(),
      }
    );

    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) {
      throw new BankingError(`Bloc Name Enquiry failed (HTTP ${res.status}).`, 502, "NAME_ENQUIRY_ERROR");
    }

    const body = (await res.json().catch(() => ({}))) as {
      data?: { account_name?: string; account_number?: string };
    };

    const accountName = body.data?.account_name;
    if (!accountName) return null;

    return {
      accountNumber,
      bankCode,
      bankName: bank?.name || bankCode,
      accountName: accountName.toUpperCase(),
      verified: true,
    };
  }

  async executeNipTransfer(params: {
    bankCode: string;
    accountNumber: string;
    amountKobo: number;
    reference: string;
    recipientName?: string;
    narration?: string;
  }): Promise<NipTransferResult> {
    const res = await this.fetchImpl(`${this.baseUrl}/transfers`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        amount: params.amountKobo,
        bank_code: params.bankCode,
        account_number: params.accountNumber,
        narration: params.narration || "AtlasLearn Transfer",
        reference: params.reference,
        ...(this.settlementAccountId ? { account_id: this.settlementAccountId } : {}),
        meta_data: { recipientName: params.recipientName || "Beneficiary" },
      }),
    });

    const body = (await res.json().catch(() => ({}))) as {
      data?: { id?: string; status?: string; fee?: number };
      message?: string;
    };

    if (!res.ok) {
      throw new BankingError(
        body.message || `Bloc NIP transfer failed (HTTP ${res.status}).`,
        502,
        "NIP_TRANSFER_ERROR"
      );
    }

    const remoteStatus = (body.data?.status || "").toLowerCase();
    return {
      providerRef: body.data?.id || `BLOC-${params.reference}`,
      status: remoteStatus === "successful" || remoteStatus === "completed" ? "COMPLETED" : "PENDING",
      feeKobo:
        typeof body.data?.fee === "number"
          ? body.data.fee
          : calculateNipFeeKobo(params.amountKobo),
    };
  }

  async fulfillBillPayment(params: {
    category: BillCategory;
    provider: string;
    customerRef: string;
    amountKobo: number;
    reference: string;
  }): Promise<BillFulfillmentResult> {
    if (this.vtpass) {
      return this.vtpass.fulfillBillPayment(params);
    }
    if (this.billsFallback) {
      return this.billsFallback(params);
    }
    throw new BankingError(
      "VTpass API keys are required for live bill payments.",
      503,
      "BILL_PROVIDER_NOT_CONFIGURED"
    );
  }

  async verifyIdentity(idType: "BVN" | "NIN", idNumber: string): Promise<KycCheckResult> {
    if (this.dojah) {
      return this.dojah.verifyIdentity(idType, idNumber);
    }
    if (this.kycFallback) {
      return this.kycFallback(idType, idNumber);
    }
    throw new BankingError(
      "Dojah API keys are required for live BVN/NIN verification.",
      503,
      "KYC_PROVIDER_NOT_CONFIGURED"
    );
  }
}

/**
 * Verifies Bloc webhook HMAC-SHA256 hex signatures in constant time.
 */
export function verifyBlocWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const sig = signatureHeader.trim();
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
