import { NextResponse } from "next/server";
import { applyDistributedRateLimit } from "@/lib/rate-limit";
import { resolveBankingCaller } from "@/lib/banking/auth";
import { getBankingProvider } from "@/lib/banking/providers/factory";
import { executeTransfer } from "@/lib/banking/ledger";
import { nameEnquirySchema, transferSchema } from "@/lib/banking/validation";
import { handleBankingApiError } from "@/lib/banking/http";

export async function GET(req: Request) {
  const limited = await applyDistributedRateLimit(req, {
    namespace: "wallet-enquiry",
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  try {
    const { searchParams } = new URL(req.url);
    const parsed = nameEnquirySchema.parse({
      bankCode: searchParams.get("bankCode") || "",
      accountNumber: searchParams.get("accountNumber") || "",
    });
    const enquiry = await getBankingProvider().resolveAccountName(
      parsed.bankCode,
      parsed.accountNumber
    );
    if (!enquiry) {
      return NextResponse.json(
        { error: "Unable to resolve account name for this bank and account number." },
        { status: 404 }
      );
    }
    return NextResponse.json(enquiry);
  } catch (error) {
    return handleBankingApiError(error);
  }
}

export async function POST(req: Request) {
  const limited = await applyDistributedRateLimit(req, {
    namespace: "wallet-transfer",
    limit: 15,
    windowMs: 60_000,
  });
  if (limited) return limited;

  try {
    const { userId, holderName } = await resolveBankingCaller(req);
    const body = transferSchema.parse(await req.json());
    const result = await executeTransfer({
      userId,
      holderName,
      ...body,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return handleBankingApiError(error);
  }
}
