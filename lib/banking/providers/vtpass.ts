import type { BillCategory } from "../types.ts";
import { BankingError } from "../errors.ts";

export interface VtpassFulfillmentResult {
  providerRef: string;
  status: "COMPLETED";
  feeKobo: number;
  token?: string;
}

const SERVICE_ID_MAP: Record<string, string> = {
  "MTN Nigeria": "mtn",
  "Airtel Nigeria": "airtel",
  "Globacom (Glo)": "glo",
  "9mobile": "etisalat",
  "MTN SME Data": "mtn-data",
  "Airtel Data": "airtel-data",
  "Glo Data": "glo-data",
  "9mobile Data": "etisalat-data",
  "IKEDC Prepaid": "ikeja-electric",
  "EKEDC Prepaid": "eko-electric",
  "AEDC Prepaid": "abuja-electric",
  "IBEDC Prepaid": "ibadan-electric",
  DStv: "dstv",
  GOtv: "gotv",
  StarTimes: "startimes",
};

export interface VtpassConfig {
  apiKey: string;
  secretKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class VtpassBillsClient {
  private readonly apiKey: string;
  private readonly secretKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: VtpassConfig) {
    this.apiKey = config.apiKey;
    this.secretKey = config.secretKey;
    this.baseUrl = (config.baseUrl || process.env.VTPASS_BASE_URL || "https://sandbox.vtpass.com/api").replace(
      /\/$/,
      ""
    );
    this.fetchImpl = config.fetchImpl || fetch;
  }

  static fromEnv(fetchImpl?: typeof fetch): VtpassBillsClient | null {
    const apiKey = process.env.VTPASS_API_KEY?.trim();
    const secretKey = process.env.VTPASS_SECRET_KEY?.trim();
    if (!apiKey || !secretKey) return null;
    return new VtpassBillsClient({ apiKey, secretKey, fetchImpl });
  }

  async fulfillBillPayment(params: {
    category: BillCategory;
    provider: string;
    customerRef: string;
    amountKobo: number;
    reference: string;
  }): Promise<VtpassFulfillmentResult> {
    const serviceID = SERVICE_ID_MAP[params.provider];
    if (!serviceID) {
      throw new BankingError(`Unsupported VTpass biller: ${params.provider}`, 400, "UNSUPPORTED_BILLER");
    }

    const feeKobo = params.category === "ELECTRICITY" || params.category === "CABLE" ? 100 * 100 : 0;
    const payload: Record<string, unknown> = {
      request_id: params.reference,
      serviceID,
      amount: Math.round(params.amountKobo / 100),
      phone: params.customerRef,
    };

    if (params.category === "ELECTRICITY") {
      payload.billersCode = params.customerRef;
      payload.variation_code = "prepaid";
    } else if (params.category === "CABLE") {
      payload.billersCode = params.customerRef;
      payload.subscription_type = "renew";
    }

    const res = await this.fetchImpl(`${this.baseUrl}/pay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-key": this.apiKey,
        "secret-key": this.secretKey,
      },
      body: JSON.stringify(payload),
    });

    const data = (await res.json().catch(() => ({}))) as {
      code?: string;
      response_description?: string;
      purchased_code?: string;
      token?: string;
      mainToken?: string;
      content?: { transactions?: { transactionId?: string } };
    };

    if (!res.ok || (data.code && data.code !== "000")) {
      throw new BankingError(
        data.response_description || "VTpass bill fulfillment failed. Please retry.",
        502,
        "BILL_PROVIDER_ERROR"
      );
    }

    const rawToken = data.token || data.mainToken || data.purchased_code;
    const cleanedToken = rawToken ? rawToken.replace(/^Token\s*:\s*/i, "").trim() : undefined;

    return {
      providerRef: data.content?.transactions?.transactionId || `VTP-${params.reference}`,
      status: "COMPLETED",
      feeKobo,
      token: params.category === "ELECTRICITY" ? cleanedToken : undefined,
    };
  }
}
