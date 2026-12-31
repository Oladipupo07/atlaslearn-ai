import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createSign, generateKeyPairSync } from "node:crypto";
import { resolveBankingCaller, verifyFirebaseIdToken } from "../lib/banking/auth.ts";
import { BankingError } from "../lib/banking/errors.ts";
import {
  AnchorBaasAdapter,
  verifyAnchorWebhookSignature,
} from "../lib/banking/providers/anchor.ts";
import {
  BlocBaasAdapter,
  verifyBlocWebhookSignature,
} from "../lib/banking/providers/bloc.ts";
import {
  MonnifyBaasAdapter,
  verifyMonnifyWebhookSignature,
} from "../lib/banking/providers/monnify.ts";
import { VtpassBillsClient } from "../lib/banking/providers/vtpass.ts";
import { DojahKycClient } from "../lib/banking/providers/dojah.ts";
import {
  createSavingsVault,
  depositByAccountNumber,
  executeTransfer,
  getOrCreateWallet,
  reconcileTransferWebhook,
  resetWalletForTest,
  setWalletPin,
} from "../lib/banking/ledger.ts";
import { withPgTransaction } from "../lib/banking/pg-ledger.ts";

function toBase64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function signTestJwt(header, payload, privateKeyPem) {
  const h = toBase64Url(JSON.stringify(header));
  const p = toBase64Url(JSON.stringify(payload));
  const signer = createSign("RSA-SHA256");
  signer.update(`${h}.${p}`);
  signer.end();
  const sig = signer
    .sign(privateKeyPem)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `${h}.${p}.${sig}`;
}

describe("Stage 3 Firebase RS256 ID token verification", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const projectId = "atlaslearn-prod";
  const nowSec = 1_800_000_000;

  it("verifies valid RS256 Firebase JWT and resolves caller UID", async () => {
    const token = signTestJwt(
      { alg: "RS256", kid: "kid-1", typ: "JWT" },
      {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: "firebase_uid_999",
        name: "Oladipupo Adeyemi",
        email: "ola@example.com",
        iat: nowSec - 60,
        exp: nowSec + 3600,
      },
      privateKey
    );

    const req = new Request("https://atlaslearn.app/api/wallet", {
      headers: {
        Authorization: `Bearer ${token}`,
        "x-atlas-user-id": "spoofed_attacker_id",
      },
    });

    const caller = await resolveBankingCaller(req, {
      projectId,
      publicKeysOverride: { "kid-1": publicKey },
      nowSeconds: nowSec,
    });

    assert.equal(caller.authVerified, true);
    assert.equal(caller.userId, "firebase_uid_999");
    assert.equal(caller.holderName, "Oladipupo Adeyemi");
  });

  it("rejects tampered signatures and expired tokens", async () => {
    const expiredToken = signTestJwt(
      { alg: "RS256", kid: "kid-1", typ: "JWT" },
      {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: "uid_1",
        iat: nowSec - 7200,
        exp: nowSec - 10,
      },
      privateKey
    );

    await assert.rejects(
      () =>
        verifyFirebaseIdToken(expiredToken, {
          projectId,
          publicKeysOverride: { "kid-1": publicKey },
          nowSeconds: nowSec,
        }),
      (err) => err instanceof BankingError && err.status === 401 && err.code === "TOKEN_EXPIRED"
    );

    const validToken = signTestJwt(
      { alg: "RS256", kid: "kid-1", typ: "JWT" },
      {
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        sub: "uid_1",
        iat: nowSec - 10,
        exp: nowSec + 600,
      },
      privateKey
    );
    const tampered = `${validToken.slice(0, -4)}AAAA`;

    await assert.rejects(
      () =>
        verifyFirebaseIdToken(tampered, {
          projectId,
          publicKeysOverride: { "kid-1": publicKey },
          nowSeconds: nowSec,
        }),
      (err) => err instanceof BankingError && err.status === 401 && err.code === "INVALID_TOKEN"
    );
  });

  it("enforces strict auth when REQUIRE_FIREBASE_AUTH=true", async () => {
    const prev = process.env.REQUIRE_FIREBASE_AUTH;
    process.env.REQUIRE_FIREBASE_AUTH = "true";
    try {
      const req = new Request("https://atlaslearn.app/api/wallet", {
        headers: { "x-atlas-user-id": "guest_123" },
      });
      await assert.rejects(
        () => resolveBankingCaller(req),
        (err) => err instanceof BankingError && err.status === 401 && err.code === "AUTH_REQUIRED"
      );
    } finally {
      if (prev === undefined) delete process.env.REQUIRE_FIREBASE_AUTH;
      else process.env.REQUIRE_FIREBASE_AUTH = prev;
    }
  });
});

describe("Stage 3 Live Provider Adapters (Anchor, Bloc, VTpass, Dojah)", () => {
  it("AnchorBaasAdapter provisions NUBAN, resolves Name Enquiry, sends NIP transfer, and checks HMAC", async () => {
    const mockFetch = async (url) => {
      const u = String(url);
      if (u.endsWith("/virtual-nubans")) {
        return Response.json({
          data: {
            id: "vn_anc_1",
            attributes: {
              accountNumber: "9988776655",
              bank: { name: "Providus Bank", nipCode: "000023" },
            },
          },
        });
      }
      if (u.includes("/payments/verify-account/058/0123456789")) {
        return Response.json({
          data: {
            attributes: {
              accountName: "Tunde Bakare",
              bank: { name: "Guaranty Trust Bank (GTBank)" },
            },
          },
        });
      }
      if (u.endsWith("/transfers")) {
        return Response.json({
          data: { id: "trf_anc_99", attributes: { status: "PENDING", fee: 2500 } },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    const anchor = new AnchorBaasAdapter({
      apiKey: "test_anchor_key",
      baseUrl: "https://api.sandbox.getanchor.co/api/v1",
      fetchImpl: mockFetch,
    });

    const nuban = await anchor.issueVirtualNuban("u1", "Oladipupo");
    assert.equal(nuban.accountNumber, "9988776655");
    assert.equal(nuban.providerAccountRef, "vn_anc_1");

    const enquiry = await anchor.resolveAccountName("058", "0123456789");
    assert.equal(enquiry?.accountName, "TUNDE BAKARE");

    const trf = await anchor.executeNipTransfer({
      bankCode: "058",
      accountNumber: "0123456789",
      amountKobo: 1_000_000,
      reference: "NIP-TEST-1",
    });
    assert.equal(trf.providerRef, "trf_anc_99");
    assert.equal(trf.status, "PENDING");
    assert.equal(trf.feeKobo, 2500);

    const raw = JSON.stringify({ event: "payment.settled" });
    const sig = createHmac("sha1", "sec_anchor").update(raw).digest("base64");
    assert.equal(verifyAnchorWebhookSignature(raw, sig, "sec_anchor"), true);
    assert.equal(verifyAnchorWebhookSignature(raw, "bad_sig", "sec_anchor"), false);
  });

  it("BlocBaasAdapter provisions NUBAN, resolves Name Enquiry, sends NIP transfer, and checks HMAC", async () => {
    const mockFetch = async (url) => {
      const u = String(url);
      if (u.endsWith("/accounts/collections")) {
        return Response.json({
          data: {
            id: "bloc_va_7",
            account_number: "8877665544",
            bank_name: "Banc Corp MFB",
            bank_code: "090581",
          },
        });
      }
      if (u.includes("/banks/resolve")) {
        return Response.json({
          data: { account_name: "Amina Yusuf", account_number: "0123456789" },
        });
      }
      if (u.endsWith("/transfers")) {
        return Response.json({
          data: { id: "bloc_trf_77", status: "successful", fee: 1000 },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    const bloc = new BlocBaasAdapter({
      secretKey: "test_bloc_key",
      baseUrl: "https://api.blochq.io/v1",
      fetchImpl: mockFetch,
    });

    const nuban = await bloc.issueVirtualNuban("u2", "Amina");
    assert.equal(nuban.accountNumber, "8877665544");
    assert.equal(nuban.providerAccountRef, "bloc_va_7");

    const enquiry = await bloc.resolveAccountName("044", "0123456789");
    assert.equal(enquiry?.accountName, "AMINA YUSUF");

    const trf = await bloc.executeNipTransfer({
      bankCode: "044",
      accountNumber: "0123456789",
      amountKobo: 250_000,
      reference: "NIP-TEST-2",
    });
    assert.equal(trf.status, "COMPLETED");
    assert.equal(trf.feeKobo, 1000);

    const raw = JSON.stringify({ event: "transaction.credit" });
    const sig = createHmac("sha256", "sec_bloc").update(raw).digest("hex");
    assert.equal(verifyBlocWebhookSignature(raw, sig, "sec_bloc"), true);
    assert.equal(verifyBlocWebhookSignature(raw, "0000", "sec_bloc"), false);
  });

  it("MonnifyBaasAdapter authenticates via OAuth, issues Reserved NUBAN, resolves Name Enquiry, sends NIP transfer, and checks HMAC-SHA512", async () => {
    let authCalls = 0;
    let lastTransferBody = null;

    const mockFetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith("/api/v1/auth/login")) {
        authCalls += 1;
        return Response.json({
          requestSuccessful: true,
          responseBody: { accessToken: "mnfy_tok_123", expiresIn: 3600 },
        });
      }
      if (u.endsWith("/api/v2/bank-transfer/reserved-accounts")) {
        return Response.json({
          requestSuccessful: true,
          responseBody: {
            accountReference: "atlas_u3",
            accounts: [
              {
                bankCode: "50515",
                bankName: "Moniepoint Microfinance Bank",
                accountNumber: "8123456780",
              },
            ],
          },
        });
      }
      if (u.includes("/api/v2/disbursements/account/validate")) {
        return Response.json({
          requestSuccessful: true,
          responseBody: { accountNumber: "0123456789", accountName: "Sadiq Musa", bankCode: "058" },
        });
      }
      if (u.endsWith("/api/v2/disbursements/single")) {
        lastTransferBody = JSON.parse(String(init?.body || "{}"));
        return Response.json({
          requestSuccessful: true,
          responseBody: { reference: "MNFY-REF-1", status: "SUCCESS", fee: 25 },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    const monnify = new MonnifyBaasAdapter({
      apiKey: "MK_TEST_sample",
      secretKey: "sec_monnify",
      contractCode: "100693834652",
      fetchImpl: mockFetch,
    });

    const nuban = await monnify.issueVirtualNuban("u3", "Sadiq Scholar");
    assert.equal(nuban.accountNumber, "8123456780");
    assert.equal(nuban.bankName, "Moniepoint Microfinance Bank");
    assert.equal(nuban.providerAccountRef, "atlas_u3");

    const enquiry = await monnify.resolveAccountName("058", "0123456789");
    assert.equal(enquiry?.accountName, "SADIQ MUSA");

    const trf = await monnify.executeNipTransfer({
      bankCode: "058",
      accountNumber: "0123456789",
      amountKobo: 1_500_000,
      reference: "NIP-MNFY-1",
      recipientName: "SADIQ MUSA",
      narration: "Books",
    });
    assert.equal(trf.status, "COMPLETED");
    assert.equal(trf.feeKobo, 2500);
    assert.equal(lastTransferBody.destinationAccountName, "SADIQ MUSA");
    assert.equal(lastTransferBody.amount, 15000);
    // Token cached across all 3 calls -> only 1 OAuth login request!
    assert.equal(authCalls, 1);

    const raw = JSON.stringify({ eventType: "SUCCESSFUL_TRANSACTION" });
    const sig = createHmac("sha512", "sec_monnify").update(raw).digest("hex");
    assert.equal(verifyMonnifyWebhookSignature(raw, sig, "sec_monnify"), true);
    assert.equal(verifyMonnifyWebhookSignature(raw, "tampered", "sec_monnify"), false);
  });

  it("VtpassBillsClient and DojahKycClient handle live REST responses cleanly", async () => {
    const vtpass = new VtpassBillsClient({
      apiKey: "k",
      secretKey: "s",
      fetchImpl: async () =>
        Response.json({
          code: "000",
          purchased_code: "Token : 1111-2222-3333-4444-5555",
          content: { transactions: { transactionId: "VTP-991" } },
        }),
    });

    const bill = await vtpass.fulfillBillPayment({
      category: "ELECTRICITY",
      provider: "IKEDC Prepaid",
      customerRef: "45021983741",
      amountKobo: 500_000,
      reference: "BILL-VTP-1",
    });
    assert.equal(bill.providerRef, "VTP-991");
    assert.equal(bill.token, "1111-2222-3333-4444-5555");

    const dojah = new DojahKycClient({
      appId: "app_1",
      secretKey: "sk_1",
      fetchImpl: async () =>
        Response.json({
          entity: { bvn: "22345678901", first_name: "Chinedu", last_name: "Okafor" },
        }),
    });

    const kyc = await dojah.verifyIdentity("BVN", "22345678901");
    assert.equal(kyc.verified, true);
    assert.equal(kyc.last4, "8901");
    assert.equal(kyc.matchedName, "Chinedu Okafor");
  });
});

describe("Stage 3 Webhook Reconciliation & PostgreSQL ACID Transaction Wrapper", () => {
  const userId = "stage3_webhook_user";

  beforeEach(() => {
    resetWalletForTest(userId);
  });

  it("credits wallet idempotently by Virtual NUBAN and reverses failed NIP transfers cleanly", async () => {
    const wallet = await getOrCreateWallet(userId, "Webhook Scholar");
    await setWalletPin(userId, "7391");
    await createSavingsVault({
      userId,
      name: "Auto Reserve",
      targetKobo: 50_000 * 100,
      lockDays: 14,
      autoSavePct: 20,
    });

    // Inbound NUBAN webhook credit (₦10,000 -> 20% = ₦2,000 auto-saved)
    const dep = await depositByAccountNumber({
      accountNumber: wallet.account.accountNumber,
      amountKobo: 10_000 * 100,
      senderName: "External GTBank Sender",
      senderBank: "GTBank",
      narration: "Invoice Payment",
      idempotencyKey: "wh:dep:ext_001",
    });
    assert.equal(dep.idempotentReplay, false);
    assert.equal(dep.snapshot.account.balanceKobo, 58_000 * 100);
    assert.equal(dep.snapshot.ledgerBalanced, true);

    // Duplicate webhook delivery must be a safe no-op
    const depReplay = await depositByAccountNumber({
      accountNumber: wallet.account.accountNumber,
      amountKobo: 10_000 * 100,
      senderName: "External GTBank Sender",
      narration: "Invoice Payment",
      idempotencyKey: "wh:dep:ext_001",
    });
    assert.equal(depReplay.idempotentReplay, true);
    assert.equal(depReplay.snapshot.account.balanceKobo, 58_000 * 100);

    // Execute outbound NIP transfer then reverse via webhook
    const trf = await executeTransfer({
      userId,
      bankCode: "058",
      accountNumber: "0123456789",
      recipientName: "CHINEDU OKAFOR",
      amountKobo: 5_000 * 100,
      narration: "Book order",
      pin: "7391",
      idempotencyKey: "trf_rev_test_001",
    });
    const balAfterTransfer = trf.snapshot.account.balanceKobo;
    assert.equal(balAfterTransfer, 58_000 * 100 - 5_000 * 100 - 10 * 100);

    const rev = await reconcileTransferWebhook({
      reference: trf.transaction.reference,
      outcome: "REVERSED",
      reason: "Receiving bank timeout",
    });
    assert.equal(rev.updated, true);
    assert.equal(rev.status, "REVERSED");

    const afterRev = await getOrCreateWallet(userId);
    assert.equal(afterRev.account.balanceKobo, 58_000 * 100);
    assert.equal(afterRev.ledgerBalanced, true);

    // Duplicate reversal webhook must not double-refund
    const revReplay = await reconcileTransferWebhook({
      reference: trf.transaction.reference,
      outcome: "REVERSED",
    });
    assert.equal(revReplay.idempotentReplay, true);
    assert.equal((await getOrCreateWallet(userId)).account.balanceKobo, 58_000 * 100);
  });

  it("commits on success and rolls back + releases client on error in withPgTransaction", async () => {
    const log = [];
    let released = 0;
    const mockPool = {
      connect: async () => ({
        query: async (sql) => {
          log.push(sql);
          return { rows: [] };
        },
        release: () => {
          released += 1;
        },
      }),
    };

    const ok = await withPgTransaction(async (client) => {
      await client.query("SELECT 1");
      return "committed";
    }, mockPool);
    assert.equal(ok, "committed");
    assert.deepEqual(log, ["BEGIN", "SELECT 1", "COMMIT"]);
    assert.equal(released, 1);

    log.length = 0;
    await assert.rejects(
      () =>
        withPgTransaction(async (client) => {
          await client.query("UPDATE ledger SET balance = -1");
          throw new Error("constraint_violation");
        }, mockPool),
      /constraint_violation/
    );
    assert.deepEqual(log, ["BEGIN", "UPDATE ledger SET balance = -1", "ROLLBACK"]);
    assert.equal(released, 2);
  });
});
