import { BankingError } from "../errors.ts";

export interface DojahKycResult {
  verified: boolean;
  last4: string;
  providerRef: string;
  matchedName?: string;
}

export interface DojahConfig {
  appId: string;
  secretKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class DojahKycClient {
  private readonly appId: string;
  private readonly secretKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: DojahConfig) {
    this.appId = config.appId;
    this.secretKey = config.secretKey;
    this.baseUrl = (config.baseUrl || process.env.DOJAH_BASE_URL || "https://api.dojah.io").replace(
      /\/$/,
      ""
    );
    this.fetchImpl = config.fetchImpl || fetch;
  }

  static fromEnv(fetchImpl?: typeof fetch): DojahKycClient | null {
    const appId = process.env.DOJAH_APP_ID?.trim();
    const secretKey = process.env.DOJAH_SECRET_KEY?.trim();
    if (!appId || !secretKey) return null;
    return new DojahKycClient({ appId, secretKey, fetchImpl });
  }

  async verifyIdentity(idType: "BVN" | "NIN", idNumber: string): Promise<DojahKycResult> {
    if (!/^\d{11}$/.test(idNumber)) {
      return { verified: false, last4: idNumber.slice(-4), providerRef: `DOJAH-INVALID-${Date.now()}` };
    }

    const endpoint =
      idType === "BVN"
        ? `${this.baseUrl}/api/v1/kyc/bvn/full?bvn=${encodeURIComponent(idNumber)}`
        : `${this.baseUrl}/api/v1/kyc/nin?nin=${encodeURIComponent(idNumber)}`;

    const res = await this.fetchImpl(endpoint, {
      method: "GET",
      headers: {
        AppId: this.appId,
        Authorization: this.secretKey,
        Accept: "application/json",
      },
    });

    if (res.status === 404 || res.status === 400) {
      return { verified: false, last4: idNumber.slice(-4), providerRef: `DOJAH-NOTFOUND-${Date.now()}` };
    }

    if (!res.ok) {
      throw new BankingError(
        `Dojah ${idType} verification service returned HTTP ${res.status}.`,
        502,
        "KYC_PROVIDER_ERROR"
      );
    }

    const data = (await res.json().catch(() => ({}))) as {
      entity?: {
        first_name?: string;
        last_name?: string;
        bvn?: string;
        nin?: string;
      };
    };

    const entity = data.entity;
    const verified = Boolean(entity && (entity.bvn || entity.nin || entity.first_name));
    const matchedName = entity
      ? [entity.first_name, entity.last_name].filter(Boolean).join(" ").trim() || undefined
      : undefined;

    return {
      verified,
      last4: idNumber.slice(-4),
      providerRef: `DOJAH-${idType}-${Date.now()}`,
      matchedName,
    };
  }
}
