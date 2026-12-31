import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { BankingError } from "./ledger";

export function handleBankingApiError(error: unknown): NextResponse {
  if (error instanceof ZodError) {
    const first = error.issues[0];
    return NextResponse.json(
      {
        error: first?.message || "Invalid request payload.",
        code: "VALIDATION_ERROR",
        issues: error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 }
    );
  }

  if (error instanceof BankingError) {
    return NextResponse.json(
      {
        error: error.message,
        code: error.code,
        details: error.details,
      },
      { status: error.status }
    );
  }

  console.error("Banking API Error:", error);
  return NextResponse.json(
    { error: "Unable to process banking request.", code: "INTERNAL_ERROR" },
    { status: 500 }
  );
}
