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

export interface MonnifyConfig {
  apiKey: string;
  secretKey: string;
  contractCode: string;
  sourceAccountNumber?: string;
  baseUrl?: string;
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

interface CachedMonnifyToken {
  accessToken: string;
  expiresAt: number;
}

/**
 * Live Monnify (by Moniepoint) Nigerian BaaS Adapter.
 * Supports:
 * - OAuth Bearer token exchange (cached until expiry)
 * - Permanent Reserved Virtual Accounts (POST /api/v2/bank-transfer/reserved-accounts)
 * - Bank Account Name Enquiry (GET /api/v1/disbursements/account/validate)
 * - Single NIP Disbursements (POST /api/v2/disbursements/single with mandatory destinationAccountName)
 * - Native Monnify NIN lookup / Dojah KYC + VTpass Bills
 * - Constant-time HMAC-SHA512 webhook verification (`monnify-signature`)
 */
export class MonnifyBaasAdapter implements BankingProviderAdapter {
  readonly providerName = "monnify" as const;
  private readonly apiKey: string;
  private readonly secretKey: string;
  private readonly contractCode: string;
  private readonly sourceAccountNumber: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly vtpass: VtpassBillsClient | null;
  private readonly dojah: DojahKycClient | null;
  private readonly billsFallback?: MonnifyConfig["billsFallback"];
  private readonly kycFallback?: MonnifyConfig["kycFallback"];
  private tokenCache: CachedMonnifyToken | null = null;

  constructor(config: MonnifyConfig) {
    this.apiKey = config.apiKey;
    this.secretKey = config.secretKey;
    this.contractCode = config.contractCode;
    this.sourceAccountNumber =
      config.sourceAccountNumber || process.env.MONNIFY_WALLET_ACCOUNT_NUMBER?.trim() || "";
    const defaultBaseUrl = config.apiKey.startsWith("MK_PROD_")
      ? "https://api.monnify.com"
      : "https://sandbox.monnify.com";
    this.baseUrl = (config.baseUrl || process.env.MONNIFY_BASE_URL || defaultBaseUrl).replace(
      /\/$/,
      ""
    );
    this.fetchImpl = config.fetchImpl || fetch;
    this.vtpass = VtpassBillsClient.fromEnv(this.fetchImpl);
    this.dojah = DojahKycClient.fromEnv(this.fetchImpl);
    this.billsFallback = config.billsFallback;
    this.kycFallback = config.kycFallback;
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    const now = Date.now();
    if (!forceRefresh && this.tokenCache && this.tokenCache.expiresAt > now + 30_000) {
      return this.tokenCache.accessToken;
    }

    const basic = Buffer.from(`${this.apiKey}:${this.secretKey}`).toString("base64");
    const res = await this.fetchImpl(`${this.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    });

    const data = (await res.json().catch(() => ({}))) as {
      requestSuccessful?: boolean;
      responseMessage?: string;
      responseBody?: { accessToken?: string; expiresIn?: number };
    };

    const accessToken = data.responseBody?.accessToken;
    if (!res.ok || !accessToken) {
      throw new BankingError(
        data.responseMessage || `Monnify authentication failed (HTTP ${res.status}).`,
        502,
        "MONNIFY_AUTH_ERROR"
      );
    }

    const expiresInSec = Number(data.responseBody?.expiresIn || 3000);
    this.tokenCache = {
      accessToken,
      expiresAt: now + expiresInSec * 1000,
    };
    return accessToken;
  }

  private async bearerHeaders(): Promise<Record<string, string>> {
    const token = await this.getAccessToken();
    return {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  async issueVirtualNuban(userId: string, holderName = "Atlas Scholar"): Promise<VirtualNubanResult> {
    const safeId = userId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "user";
    const accountReference = `atlas_${safeId}`;
    const headers = await this.bearerHeaders();

    const payload: Record<string, unknown> = {
      accountReference,
      accountName: holderName,
      currencyCode: "NGN",
      contractCode: this.contractCode,
      customerEmail: `${safeId.toLowerCase()}@wallet.atlaslearn.ng`,
      customerName: holderName,
      getAllAvailableBanks: true,
    };

    const res = await this.fetchImpl(`${this.baseUrl}/api/v2/bank-transfer/reserved-accounts`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });

    const body = (await res.json().catch(() => ({}))) as {
      requestSuccessful?: boolean;
      responseMessage?: string;
      responseBody?: {
        accountReference?: string;
        accounts?: Array<{
          bankCode?: string;
          bankName?: string;
          accountNumber?: string;
        }>;
      };
    };

    let account = body.responseBody?.accounts?.[0];

    // If this reference already exists on Monnify, fetch the existing reserved account idempotently
    if (!account && (res.status === 400 || res.status === 409)) {
      const lookupRes = await this.fetchImpl(
        `${this.baseUrl}/api/v2/bank-transfer/reserved-accounts/${encodeURIComponent(accountReference)}`,
        { method: "GET", headers }
      );
      if (lookupRes.ok) {
        const lookupBody = (await lookupRes.json().catch(() => ({}))) as typeof body;
        account = lookupBody.responseBody?.accounts?.[0];
      }
    }

    if (!account?.accountNumber) {
      throw new BankingError(
        body.responseMessage || `Monnify reserved account creation failed (HTTP ${res.status}).`,
        502,
        "BAAS_PROVISION_ERROR"
      );
    }

    return {
      accountNumber: account.accountNumber,
      bankName: account.bankName || "Moniepoint MFB (Monnify)",
      bankCode: account.bankCode || "50515",
      providerAccountRef: body.responseBody?.accountReference || accountReference,
    };
  }

  async resolveAccountName(bankCode: string, accountNumber: string): Promise<NameEnquiryResult | null> {
    if (!/^\d{10}$/.test(accountNumber)) return null;
    const bank = NIGERIAN_BANKS.find((b) => b.code === bankCode);
    const headers = await this.bearerHeaders();

    const res = await this.fetchImpl(
      `${this.baseUrl}/api/v2/disbursements/account/validate?accountNumber=${encodeURIComponent(
        accountNumber
      )}&bankCode=${encodeURIComponent(bankCode)}`,
      { method: "GET", headers }
    );

    if (res.status === 404 || res.status === 400 || res.status === 422) return null;
    if (!res.ok) {
      throw new BankingError(
        `Monnify Name Enquiry failed (HTTP ${res.status}).`,
        502,
        "NAME_ENQUIRY_ERROR"
      );
    }

    const body = (await res.json().catch(() => ({}))) as {
      requestSuccessful?: boolean;
      responseBody?: {
        accountNumber?: string;
        accountName?: string;
        bankCode?: string;
      };
    };

    const accountName = body.responseBody?.accountName;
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
    const headers = await this.bearerHeaders();
    const amountNaira = Number((params.amountKobo / 100).toFixed(2));

    const payload: Record<string, unknown> = {
      amount: amountNaira,
      reference: params.reference,
      narration: params.narration || "AtlasLearn Transfer",
      destinationBankCode: params.bankCode,
      destinationAccountNumber: params.accountNumber,
      destinationAccountName: params.recipientName || "Beneficiary",
      currency: "NGN",
      ...(this.sourceAccountNumber ? { sourceAccountNumber: this.sourceAccountNumber } : {}),
    };

    const res = await this.fetchImpl(`${this.baseUrl}/api/v2/disbursements/single`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });

    const body = (await res.json().catch(() => ({}))) as {
      requestSuccessful?: boolean;
      responseMessage?: string;
      responseBody?: {
        reference?: string;
        status?: string;
        fee?: number;
      };
    };

    if (!res.ok || body.requestSuccessful === false) {
      throw new BankingError(
        body.responseMessage || `Monnify NIP disbursement failed (HTTP ${res.status}).`,
        502,
        "NIP_TRANSFER_ERROR"
      );
    }

    const remoteStatus = (body.responseBody?.status || "").toUpperCase();
    const remoteFeeKobo =
      typeof body.responseBody?.fee === "number"
        ? Math.round(body.responseBody.fee * 100)
        : calculateNipFeeKobo(params.amountKobo);

    return {
      providerRef: body.responseBody?.reference || `MNFY-${params.reference}`,
      status: remoteStatus === "SUCCESS" || remoteStatus === "COMPLETED" ? "COMPLETED" : "PENDING",
      feeKobo: remoteFeeKobo,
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
      "Configure VTpass API keys to enable live utility bill vending.",
      503,
      "BILL_PROVIDER_NOT_CONFIGURED"
    );
  }

  async verifyIdentity(idType: "BVN" | "NIN", idNumber: string): Promise<KycCheckResult> {
    if (this.dojah) {
      return this.dojah.verifyIdentity(idType, idNumber);
    }

    if (idType === "NIN" && /^\d{11}$/.test(idNumber)) {
      try {
        const headers = await this.bearerHeaders();
        const res = await this.fetchImpl(`${this.baseUrl}/api/v1/vas/nin-details`, {
          method: "POST",
          headers,
          body: JSON.stringify({ nin: idNumber }),
        });
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            requestSuccessful?: boolean;
            responseBody?: { firstName?: string; lastName?: string; nin?: string };
          };
          if (body.requestSuccessful && body.responseBody) {
            return {
              verified: true,
              last4: idNumber.slice(-4),
              providerRef: `MNFY-NIN-${Date.now()}`,
              matchedName: [body.responseBody.firstName, body.responseBody.lastName]
                .filter(Boolean)
                .join(" ")
                .trim() || undefined,
            };
          }
        }
      } catch {
        // Fall through to sandbox fallback if configured
      }
    }

    if (this.kycFallback) {
      return this.kycFallback(idType, idNumber);
    }
    throw new BankingError(
      "Configure Dojah API keys for live BVN/NIN identity verification.",
      503,
      "KYC_PROVIDER_NOT_CONFIGURED"
    );
  }
}

/**
 * Verifies Monnify live webhook signatures (`monnify-signature` header):
 * lowercase hex HMAC-SHA512 of raw request body keyed with MONNIFY_SECRET_KEY.
 */
export function verifyMonnifyWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  secretKey: string
): boolean {
  if (!signatureHeader || !secretKey) return false;
  const sig = signatureHeader.trim().toLowerCase();
  const expected = createHmac("sha512", secretKey).update(rawBody).digest("hex").toLowerCase();
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
