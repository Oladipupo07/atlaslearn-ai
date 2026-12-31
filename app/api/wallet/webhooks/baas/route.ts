import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { BankingError } from "@/lib/banking/errors";
import { handleBankingApiError } from "@/lib/banking/http";
import { depositByAccountNumber, reconcileTransferWebhook } from "@/lib/banking/ledger";
import { verifyAnchorWebhookSignature } from "@/lib/banking/providers/anchor";
import { verifyBlocWebhookSignature } from "@/lib/banking/providers/bloc";
import { verifyMonnifyWebhookSignature } from "@/lib/banking/providers/monnify";

interface NormalizedWebhookEvent {
  kind: "DEPOSIT" | "TRANSFER_SETTLED" | "TRANSFER_REVERSED" | "IGNORED";
  accountNumber?: string;
  amountKobo?: number;
  senderName?: string;
  senderBank?: string;
  narration?: string;
  reference?: string;
  idempotencyKey?: string;
  reason?: string;
}

function verifyGenericSignature(rawBody: string, headerSig: string, secret: string): boolean {
  if (!headerSig || !secret) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(headerSig.trim());
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function verifyIncomingSignature(req: Request, rawBody: string): { provider: string; valid: boolean } {
  const monnifySig = req.headers.get("monnify-signature");
  const anchorSig = req.headers.get("x-anchor-signature");
  const blocSig = req.headers.get("x-bloc-signature");
  const genericSig = req.headers.get("x-atlas-webhook-signature");

  const monnifySecret = process.env.MONNIFY_SECRET_KEY?.trim();
  const anchorSecret = process.env.ANCHOR_WEBHOOK_SECRET?.trim();
  const blocSecret = process.env.BLOC_WEBHOOK_SECRET?.trim();
  const genericSecret = process.env.BAAS_WEBHOOK_SECRET?.trim();

  if (!monnifySecret && !anchorSecret && !blocSecret && !genericSecret) {
    throw new BankingError(
      "Webhook secret is not configured on the server (set MONNIFY_SECRET_KEY, ANCHOR_WEBHOOK_SECRET, BLOC_WEBHOOK_SECRET, or BAAS_WEBHOOK_SECRET).",
      503,
      "WEBHOOK_SECRET_NOT_CONFIGURED"
    );
  }

  if (monnifySig && monnifySecret) {
    return { provider: "monnify", valid: verifyMonnifyWebhookSignature(rawBody, monnifySig, monnifySecret) };
  }
  if (anchorSig && anchorSecret) {
    return { provider: "anchor", valid: verifyAnchorWebhookSignature(rawBody, anchorSig, anchorSecret) };
  }
  if (blocSig && blocSecret) {
    return { provider: "bloc", valid: verifyBlocWebhookSignature(rawBody, blocSig, blocSecret) };
  }
  if (genericSig && genericSecret) {
    return { provider: "sandbox", valid: verifyGenericSignature(rawBody, genericSig, genericSecret) };
  }

  return { provider: "unknown", valid: false };
}

function normalizeWebhookPayload(payload: Record<string, unknown>): NormalizedWebhookEvent {
  // 1. Monnify webhook payload format ({ eventType, eventData })
  const monnifyEventType = typeof payload.eventType === "string" ? payload.eventType.toUpperCase() : "";
  if (monnifyEventType && payload.eventData && typeof payload.eventData === "object") {
    const ed = payload.eventData as Record<string, unknown>;

    if (monnifyEventType === "SUCCESSFUL_TRANSACTION") {
      const destInfo = (ed.destinationAccountInformation as Record<string, unknown> | undefined) || {};
      const acctDetails = (ed.accountDetails as Record<string, unknown> | undefined) || {};
      const sources = Array.isArray(ed.paymentSourceInformation)
        ? (ed.paymentSourceInformation[0] as Record<string, unknown> | undefined)
        : undefined;
      const customer = (ed.customer as Record<string, unknown> | undefined) || {};

      const accountNumber = String(
        destInfo.accountNumber || acctDetails.accountNumber || ed.accountNumber || ""
      ).trim();
      const amountNaira = Number(ed.amountPaid ?? ed.settlementAmount ?? 0);
      const amountKobo = Math.round(amountNaira * 100);
      const ref = String(
        ed.transactionReference || ed.paymentReference || `mnfy_${Date.now()}`
      ).trim();

      if (/^\d{10}$/.test(accountNumber) && amountKobo > 0) {
        return {
          kind: "DEPOSIT",
          accountNumber,
          amountKobo,
          senderName: String(
            sources?.accountName || customer.name || "Monnify Inbound Sender"
          ).slice(0, 80),
          senderBank: String(sources?.bankName || destInfo.bankName || "Monnify NIP").slice(0, 60),
          narration: String(ed.paymentDescription || "Inbound Reserved Account Transfer").slice(
            0,
            140
          ),
          reference: ref,
          idempotencyKey: `wh:mnfy:${ref}`,
        };
      }
    }

    if (monnifyEventType === "SUCCESSFUL_DISBURSEMENT") {
      const ref = String(ed.reference || "").trim();
      if (ref) return { kind: "TRANSFER_SETTLED", reference: ref };
    }

    if (monnifyEventType === "FAILED_DISBURSEMENT" || monnifyEventType === "REVERSED_DISBURSEMENT") {
      const ref = String(ed.reference || "").trim();
      if (ref) {
        return {
          kind: "TRANSFER_REVERSED",
          reference: ref,
          reason: String(ed.transactionDescription || "Monnify disbursement failed/reversed"),
        };
      }
    }
  }

  // 2. Anchor / Bloc / Sandbox webhook payload format
  const eventName = String(payload.event || payload.type || "").toLowerCase();
  const data = (payload.data as Record<string, unknown> | undefined) || payload;
  const attrs = (data.attributes as Record<string, unknown> | undefined) || data;

  if (
    eventName.includes("deposit") ||
    eventName.includes("payment.settled") ||
    eventName.includes("credit")
  ) {
    const accountNumber = String(
      attrs.virtualAccountNumber ||
        attrs.accountNumber ||
        attrs.account_number ||
        attrs.destinationAccountNumber ||
        ""
    ).trim();
    const amountKobo = Math.round(Number(attrs.amountKobo ?? attrs.amount ?? 0));
    const ref = String(
      attrs.reference || attrs.paymentReference || data.id || payload.id || `wh_${Date.now()}`
    ).trim();

    if (/^\d{10}$/.test(accountNumber) && amountKobo > 0) {
      return {
        kind: "DEPOSIT",
        accountNumber,
        amountKobo,
        senderName: String(
          attrs.senderName || attrs.sourceAccountName || attrs.originator_name || "NIP Inbound Sender"
        ).slice(0, 80),
        senderBank: String(
          attrs.senderBank || attrs.sourceBankName || attrs.bank_name || "NIP Clearing"
        ).slice(0, 60),
        narration: String(attrs.narration || attrs.reason || "Inbound NUBAN Deposit").slice(0, 140),
        reference: ref,
        idempotencyKey: `wh:dep:${ref}`,
      };
    }
  }

  if (eventName.includes("transfer")) {
    const reference = String(attrs.reference || data.reference || "").trim();
    if (!reference) return { kind: "IGNORED" };

    if (eventName.includes("fail") || eventName.includes("revers")) {
      return {
        kind: "TRANSFER_REVERSED",
        reference,
        reason: String(attrs.failureReason || attrs.reason || "NIP transfer reversed by receiving bank"),
      };
    }
    if (eventName.includes("settle") || eventName.includes("success") || eventName.includes("complete")) {
      return { kind: "TRANSFER_SETTLED", reference };
    }
  }

  return { kind: "IGNORED" };
}

/**
 * Signed inbound BaaS webhook endpoint (Monnify / Anchor / Bloc / Sandbox).
 * Reconciles inbound NUBAN deposits and outbound NIP transfer settlements/reversals idempotently.
 */
export async function POST(req: Request) {
  try {
    const rawBody = await req.text();
    const verification = verifyIncomingSignature(req, rawBody);

    if (!verification.valid) {
      throw new BankingError(
        "Invalid or missing BaaS webhook HMAC signature.",
        401,
        "INVALID_WEBHOOK_SIGNATURE"
      );
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      throw new BankingError("Malformed JSON webhook payload.", 400, "INVALID_JSON");
    }

    const event = normalizeWebhookPayload(parsed);

    if (event.kind === "DEPOSIT" && event.accountNumber && event.amountKobo && event.idempotencyKey) {
      const result = await depositByAccountNumber({
        accountNumber: event.accountNumber,
        amountKobo: event.amountKobo,
        senderName: event.senderName || "NIP Inbound Sender",
        senderBank: event.senderBank,
        narration: event.narration || "Inbound NUBAN Deposit",
        idempotencyKey: event.idempotencyKey,
      });

      return NextResponse.json({
        received: true,
        provider: verification.provider,
        action: "DEPOSIT_CREDITED",
        idempotentReplay: result.idempotentReplay,
        reference: result.transaction.reference,
      });
    }

    if (event.kind === "TRANSFER_SETTLED" && event.reference) {
      const result = await reconcileTransferWebhook({
        reference: event.reference,
        outcome: "COMPLETED",
      });
      return NextResponse.json({
        received: true,
        provider: verification.provider,
        action: "TRANSFER_SETTLED",
        ...result,
      });
    }

    if (event.kind === "TRANSFER_REVERSED" && event.reference) {
      const result = await reconcileTransferWebhook({
        reference: event.reference,
        outcome: "REVERSED",
        reason: event.reason,
      });
      return NextResponse.json({
        received: true,
        provider: verification.provider,
        action: "TRANSFER_REVERSED",
        ...result,
      });
    }

    return NextResponse.json({
      received: true,
      provider: verification.provider,
      action: "IGNORED",
    });
  } catch (error) {
    return handleBankingApiError(error);
  }
}
