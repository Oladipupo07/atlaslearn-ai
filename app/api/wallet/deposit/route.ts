import { NextResponse } from "next/server";
import { applyDistributedRateLimit } from "@/lib/rate-limit";
import { resolveBankingCaller } from "@/lib/banking/auth";
import { BankingError } from "@/lib/banking/errors";
import { depositToWallet } from "@/lib/banking/ledger";
import { getBankingProvider } from "@/lib/banking/providers/factory";
import { depositSchema } from "@/lib/banking/validation";
import { handleBankingApiError } from "@/lib/banking/http";

export async function POST(req: Request) {
  const limited = await applyDistributedRateLimit(req, {
    namespace: "wallet-deposit",
    limit: 20,
    windowMs: 60_000,
  });
  if (limited) return limited;

  try {
    if (getBankingProvider().providerName !== "sandbox") {
      throw new BankingError(
        "Simulated deposits are disabled in live banking mode. Transfer real Naira to your Virtual NUBAN instead.",
        403,
        "LIVE_DEPOSIT_USE_NUBAN"
      );
    }

    const { userId, holderName } = await resolveBankingCaller(req);
    const body = depositSchema.parse(await req.json());
    const result = await depositToWallet({
      userId,
      holderName,
      amountKobo: body.amountKobo,
      senderName: body.senderName,
      narration: body.narration,
      idempotencyKey: body.idempotencyKey,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return handleBankingApiError(error);
  }
}
