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

export interface AnchorConfig {
  apiKey: string;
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
 * Live Anchor (getanchor.co) Nigerian BaaS Adapter.
 * Handles Virtual NUBAN issuance, NIP Name Enquiry, NIP Outbound Transfers,
 * and HMAC webhook signature verification, delegating bills to VTpass and KYC to Dojah.
 */
export class AnchorBaasAdapter implements BankingProviderAdapter {
  readonly providerName = "anchor" as const;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly settlementAccountId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly vtpass: VtpassBillsClient | null;
  private readonly dojah: DojahKycClient | null;
  private readonly billsFallback?: AnchorConfig["billsFallback"];
  private readonly kycFallback?: AnchorConfig["kycFallback"];

  constructor(config: AnchorConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = (
      config.baseUrl ||
      process.env.ANCHOR_BASE_URL ||
      "https://api.sandbox.getanchor.co/api/v1"
    ).replace(/\/$/, "");
    this.settlementAccountId =
      config.settlementAccountId || process.env.ANCHOR_SETTLEMENT_ACCOUNT_ID?.trim() || "";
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
      "x-anchor-key": this.apiKey,
    };
  }

  async issueVirtualNuban(userId: string, holderName: string): Promise<VirtualNubanResult> {
    const res = await this.fetchImpl(`${this.baseUrl}/virtual-nubans`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        data: {
          type: "VirtualNuban",
          attributes: {
            virtualAccountDetail: {
              name: holderName,
              permanent: true,
              isDefault: true,
            },
            provider: "providus",
            metadata: { atlasUserId: userId },
          },
          ...(this.settlementAccountId
            ? {
                relationships: {
                  settlementAccount: {
                    data: { id: this.settlementAccountId, type: "DepositAccount" },
                  },
                },
              }
            : {}),
        },
      }),
    });

    const body = (await res.json().catch(() => ({}))) as {
      data?: {
        id?: string;
        attributes?: {
          accountNumber?: string;
          bank?: { name?: string; nipCode?: string };
        };
      };
      errors?: Array<{ detail?: string }>;
    };

    const acctNum = body.data?.attributes?.accountNumber;
    if (!res.ok || !acctNum) {
      throw new BankingError(
        body.errors?.[0]?.detail || `Anchor virtual NUBAN provisioning failed (HTTP ${res.status}).`,
        502,
        "BAAS_PROVISION_ERROR"
      );
    }

    return {
      accountNumber: acctNum,
      bankName: body.data?.attributes?.bank?.name || "Providus Bank (Anchor)",
      bankCode: body.data?.attributes?.bank?.nipCode || "000023",
      providerAccountRef: body.data?.id,
    };
  }

  async resolveAccountName(bankCode: string, accountNumber: string): Promise<NameEnquiryResult | null> {
    if (!/^\d{10}$/.test(accountNumber)) return null;
    const bank = NIGERIAN_BANKS.find((b) => b.code === bankCode);

    const res = await this.fetchImpl(
      `${this.baseUrl}/payments/verify-account/${encodeURIComponent(bankCode)}/${encodeURIComponent(accountNumber)}`,
      {
        method: "GET",
        headers: this.headers(),
      }
    );

    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) {
      throw new BankingError(`Anchor Name Enquiry failed (HTTP ${res.status}).`, 502, "NAME_ENQUIRY_ERROR");
    }

    const body = (await res.json().catch(() => ({}))) as {
      data?: {
        attributes?: {
          accountName?: string;
          accountNumber?: string;
          bank?: { name?: string; nipCode?: string };
        };
      };
    };

    const accountName = body.data?.attributes?.accountName;
    if (!accountName) return null;

    return {
      accountNumber,
      bankCode,
      bankName: body.data?.attributes?.bank?.name || bank?.name || bankCode,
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
        data: {
          type: "NIPTransfer",
          attributes: {
            currency: "NGN",
            amount: params.amountKobo,
            reason: params.narration || "AtlasLearn Transfer",
            reference: params.reference,
            counterParty: {
              bankCode: params.bankCode,
              accountNumber: params.accountNumber,
              accountName: params.recipientName || "Beneficiary",
            },
          },
          ...(this.settlementAccountId
            ? {
                relationships: {
                  account: {
                    data: { id: this.settlementAccountId, type: "DepositAccount" },
                  },
                },
              }
            : {}),
        },
      }),
    });

    const body = (await res.json().catch(() => ({}))) as {
      data?: { id?: string; attributes?: { status?: string; fee?: number } };
      errors?: Array<{ detail?: string }>;
    };

    if (!res.ok) {
      throw new BankingError(
        body.errors?.[0]?.detail || `Anchor NIP transfer failed (HTTP ${res.status}).`,
        502,
        "NIP_TRANSFER_ERROR"
      );
    }

    const remoteStatus = (body.data?.attributes?.status || "").toUpperCase();
    return {
      providerRef: body.data?.id || `ANC-${params.reference}`,
      status: remoteStatus === "COMPLETED" || remoteStatus === "SETTLED" ? "COMPLETED" : "PENDING",
      feeKobo:
        typeof body.data?.attributes?.fee === "number"
          ? body.data.attributes.fee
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
      "VTpass API keys are required for live bill payments on Anchor.",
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
 * Verifies Anchor webhook HMAC signatures (HMAC-SHA1 base64 per Anchor docs, or HMAC-SHA256 hex).
 */
export function verifyAnchorWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const sig = signatureHeader.trim();

  const expectedSha1B64 = createHmac("sha1", secret).update(rawBody).digest("base64");
  const expectedSha256Hex = createHmac("sha256", secret).update(rawBody).digest("hex");

  for (const expected of [expectedSha1B64, expectedSha256Hex]) {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length === b.length && timingSafeEqual(a, b)) {
      return true;
    }
  }
  return false;
}
