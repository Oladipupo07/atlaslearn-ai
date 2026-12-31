import { NextResponse } from "next/server";
import { applyRateLimit } from "@/lib/rate-limit";
import { resolveBankingCaller } from "@/lib/banking/auth";
import { upgradeKycTier } from "@/lib/banking/ledger";
import { kycUpgradeSchema } from "@/lib/banking/validation";
import { handleBankingApiError } from "@/lib/banking/http";

export async function POST(req: Request) {
  const limited = applyRateLimit(req, { namespace: "wallet-kyc", limit: 10, windowMs: 60_000 });
  if (limited) return limited;

  try {
    const { userId, holderName } = resolveBankingCaller(req);
    const body = kycUpgradeSchema.parse(await req.json());
    const snapshot = upgradeKycTier({
      userId,
      holderName,
      idType: body.idType,
      idNumber: body.idNumber,
    });
    return NextResponse.json({ success: true, snapshot });
  } catch (error) {
    return handleBankingApiError(error);
  }
}
