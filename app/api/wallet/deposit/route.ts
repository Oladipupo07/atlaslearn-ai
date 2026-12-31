import { NextResponse } from "next/server";
import { applyRateLimit } from "@/lib/rate-limit";
import { resolveBankingCaller } from "@/lib/banking/auth";
import { depositToWallet } from "@/lib/banking/ledger";
import { depositSchema } from "@/lib/banking/validation";
import { handleBankingApiError } from "@/lib/banking/http";

export async function POST(req: Request) {
  const limited = applyRateLimit(req, { namespace: "wallet-deposit", limit: 20, windowMs: 60_000 });
  if (limited) return limited;

  try {
    const { userId, holderName } = resolveBankingCaller(req);
    const body = depositSchema.parse(await req.json());
    const result = depositToWallet({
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
