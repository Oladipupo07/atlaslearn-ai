import { NextResponse } from "next/server";
import { applyDistributedRateLimit } from "@/lib/rate-limit";
import { resolveBankingCaller } from "@/lib/banking/auth";
import { payBill } from "@/lib/banking/ledger";
import { billPaymentSchema } from "@/lib/banking/validation";
import { handleBankingApiError } from "@/lib/banking/http";

export async function POST(req: Request) {
  const limited = await applyDistributedRateLimit(req, {
    namespace: "wallet-bills",
    limit: 15,
    windowMs: 60_000,
  });
  if (limited) return limited;

  try {
    const { userId, holderName } = await resolveBankingCaller(req);
    const body = billPaymentSchema.parse(await req.json());
    const result = await payBill({
      userId,
      holderName,
      ...body,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return handleBankingApiError(error);
  }
}
