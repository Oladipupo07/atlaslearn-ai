import { NextResponse } from "next/server";
import { applyDistributedRateLimit } from "@/lib/rate-limit";
import { resolveBankingCaller } from "@/lib/banking/auth";
import { getOrCreateWallet } from "@/lib/banking/ledger";
import { BILL_PROVIDERS, NIGERIAN_BANKS } from "@/lib/banking/baas-adapter";
import { getRuntimeBankingMode } from "@/lib/banking/providers/factory";
import { handleBankingApiError } from "@/lib/banking/http";

export async function GET(req: Request) {
  const limited = await applyDistributedRateLimit(req, {
    namespace: "wallet-read",
    limit: 60,
    windowMs: 60_000,
  });
  if (limited) return limited;

  try {
    const { userId, holderName, authVerified } = await resolveBankingCaller(req);
    const snapshot = await getOrCreateWallet(userId, holderName);
    return NextResponse.json({
      ...snapshot,
      authVerified,
      runtimeMode: getRuntimeBankingMode(),
      banks: NIGERIAN_BANKS,
      billProviders: BILL_PROVIDERS,
    });
  } catch (error) {
    return handleBankingApiError(error);
  }
}
