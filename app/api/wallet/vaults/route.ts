import { NextResponse } from "next/server";
import { applyDistributedRateLimit } from "@/lib/rate-limit";
import { resolveBankingCaller } from "@/lib/banking/auth";
import {
  createSavingsVault,
  fundSavingsVault,
  withdrawSavingsVault,
} from "@/lib/banking/ledger";
import { vaultActionSchema } from "@/lib/banking/validation";
import { handleBankingApiError } from "@/lib/banking/http";

export async function POST(req: Request) {
  const limited = await applyDistributedRateLimit(req, {
    namespace: "wallet-vaults",
    limit: 20,
    windowMs: 60_000,
  });
  if (limited) return limited;

  try {
    const { userId, holderName } = await resolveBankingCaller(req);
    const body = vaultActionSchema.parse(await req.json());

    if (body.action === "CREATE") {
      const result = await createSavingsVault({
        userId,
        holderName,
        name: body.name,
        targetKobo: body.targetKobo,
        lockDays: body.lockDays,
        autoSavePct: body.autoSavePct,
      });
      return NextResponse.json({ success: true, ...result });
    }

    if (body.action === "FUND") {
      const result = await fundSavingsVault({
        userId,
        holderName,
        vaultId: body.vaultId,
        amountKobo: body.amountKobo,
        pin: body.pin,
        idempotencyKey: body.idempotencyKey,
      });
      return NextResponse.json({ success: true, ...result });
    }

    const result = await withdrawSavingsVault({
      userId,
      holderName,
      vaultId: body.vaultId,
      amountKobo: body.amountKobo,
      pin: body.pin,
      idempotencyKey: body.idempotencyKey,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return handleBankingApiError(error);
  }
}
