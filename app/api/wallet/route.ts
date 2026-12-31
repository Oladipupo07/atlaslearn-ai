import { NextResponse } from "next/server";
import { applyRateLimit } from "@/lib/rate-limit";
import { resolveBankingCaller } from "@/lib/banking/auth";
import { getOrCreateWallet } from "@/lib/banking/ledger";
import { BILL_PROVIDERS, NIGERIAN_BANKS } from "@/lib/banking/baas-adapter";
import { handleBankingApiError } from "@/lib/banking/http";

export async function GET(req: Request) {
  const limited = applyRateLimit(req, { namespace: "wallet-read", limit: 60, windowMs: 60_000 });
  if (limited) return limited;

  try {
    const { userId, holderName } = resolveBankingCaller(req);
    const snapshot = getOrCreateWallet(userId, holderName);
    return NextResponse.json({
      ...snapshot,
      banks: NIGERIAN_BANKS,
      billProviders: BILL_PROVIDERS,
    });
  } catch (error) {
    return handleBankingApiError(error);
  }
}
