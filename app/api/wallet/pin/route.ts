import { NextResponse } from "next/server";
import { applyDistributedRateLimit } from "@/lib/rate-limit";
import { resolveBankingCaller } from "@/lib/banking/auth";
import { setWalletPin } from "@/lib/banking/ledger";
import { setPinSchema } from "@/lib/banking/validation";
import { handleBankingApiError } from "@/lib/banking/http";

export async function POST(req: Request) {
  const limited = await applyDistributedRateLimit(req, {
    namespace: "wallet-pin",
    limit: 10,
    windowMs: 60_000,
  });
  if (limited) return limited;

  try {
    const { userId, holderName } = await resolveBankingCaller(req);
    const body = setPinSchema.parse(await req.json());
    const snapshot = await setWalletPin(userId, body.pin, body.currentPin, holderName);
    return NextResponse.json({ success: true, snapshot });
  } catch (error) {
    return handleBankingApiError(error);
  }
}
