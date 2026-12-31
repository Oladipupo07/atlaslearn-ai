import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  hashTransactionPin,
  isWeakPin,
  MAX_PIN_ATTEMPTS,
  verifyTransactionPin,
} from "../lib/banking/pin.ts";
import {
  billPaymentSchema,
  depositSchema,
  kycUpgradeSchema,
  nameEnquirySchema,
  setPinSchema,
  transferSchema,
  vaultActionSchema,
} from "../lib/banking/validation.ts";
import {
  BankingError,
  createSavingsVault,
  depositToWallet,
  executeTransfer,
  fundSavingsVault,
  getOrCreateWallet,
  payBill,
  resetWalletForTest,
  setWalletPin,
  upgradeKycTier,
  withdrawSavingsVault,
} from "../lib/banking/ledger.ts";
import { calculateNipFeeKobo, bankingProvider } from "../lib/banking/baas-adapter.ts";

describe("Transaction PIN cryptography", () => {
  it("hashes with unique random salts and verifies in constant time", () => {
    const first = hashTransactionPin("7391");
    const second = hashTransactionPin("7391");

    assert.notEqual(first.salt, second.salt);
    assert.notEqual(first.hash, second.hash);
    assert.equal(verifyTransactionPin("7391", first.hash, first.salt), true);
    assert.equal(verifyTransactionPin("7392", first.hash, first.salt), false);
    assert.equal(verifyTransactionPin("7391", "", ""), false);
  });

  it("flags common weak PINs", () => {
    assert.equal(isWeakPin("0000"), true);
    assert.equal(isWeakPin("1234"), true);
    assert.equal(isWeakPin("4321"), true);
    assert.equal(isWeakPin("7391"), false);
  });
});

describe("Zod banking request validation", () => {
  it("enforces 10-digit NUBAN, integer kobo amounts, 4-digit PIN, and 11-digit BVN/NIN", () => {
    assert.equal(setPinSchema.safeParse({ pin: "7391" }).success, true);
    assert.equal(setPinSchema.safeParse({ pin: "123" }).success, false);

    assert.equal(
      nameEnquirySchema.safeParse({ bankCode: "058", accountNumber: "0123456789" }).success,
      true
    );
    assert.equal(
      nameEnquirySchema.safeParse({ bankCode: "058", accountNumber: "12345" }).success,
      false
    );

    assert.equal(
      depositSchema.safeParse({
        amountKobo: 150_000,
        idempotencyKey: "dep_12345678",
      }).success,
      true
    );
    // Reject floating-point Naira amounts
    assert.equal(
      depositSchema.safeParse({
        amountKobo: 150.5,
        idempotencyKey: "dep_12345678",
      }).success,
      false
    );

    assert.equal(
      transferSchema.safeParse({
        bankCode: "058",
        accountNumber: "0123456789",
        recipientName: "CHINEDU OKAFOR",
        amountKobo: 200_000,
        narration: "Hostel food contribution",
        pin: "7391",
        idempotencyKey: "trf_12345678",
      }).success,
      true
    );

    assert.equal(
      billPaymentSchema.safeParse({
        category: "ELECTRICITY",
        provider: "IKEDC Prepaid",
        customerRef: "45021983741",
        amountKobo: 500_000,
        pin: "7391",
        idempotencyKey: "bill_12345678",
      }).success,
      true
    );

    assert.equal(
      vaultActionSchema.safeParse({
        action: "CREATE",
        name: "NYSC Emergency Fund",
        targetKobo: 10_000_000,
        lockDays: 30,
        autoSavePct: 10,
      }).success,
      true
    );

    assert.equal(kycUpgradeSchema.safeParse({ idType: "BVN", idNumber: "22345678901" }).success, true);
    assert.equal(kycUpgradeSchema.safeParse({ idType: "NIN", idNumber: "12345" }).success, false);
  });
});

describe("Double-entry kobo banking core", () => {
  const userId = "test_banking_user";

  beforeEach(() => {
    resetWalletForTest(userId);
  });

  it("provisions a deterministic 10-digit NUBAN with balanced initial double-entry seed", async () => {
    const snap = await getOrCreateWallet(userId, "Oladipupo Test");
    assert.match(snap.account.accountNumber, /^\d{10}$/);
    assert.equal(snap.account.balanceKobo, 50_000 * 100);
    assert.equal(snap.account.kycTier, "TIER_1");
    assert.equal(snap.account.hasPin, false);
    assert.equal(snap.ledgerBalanced, true);
    assert.equal(snap.totalDebitsKobo, snap.totalCreditsKobo);
    assert.equal(snap.totalDebitsKobo, 50_000 * 100);
  });

  it("rejects weak PINs and enforces 5-attempt lockout", async () => {
    await assert.rejects(
      () => setWalletPin(userId, "1234"),
      (err) => err instanceof BankingError && err.code === "WEAK_PIN" && err.status === 400
    );

    const afterPin = await setWalletPin(userId, "7391");
    assert.equal(afterPin.account.hasPin, true);

    for (let i = 1; i < MAX_PIN_ATTEMPTS; i++) {
      await assert.rejects(
        () =>
          executeTransfer({
            userId,
            bankCode: "058",
            accountNumber: "0123456789",
            recipientName: "CHINEDU OKAFOR",
            amountKobo: 100_000,
            narration: "Lunch split",
            pin: "9998",
            idempotencyKey: `trf_bad_${i}_12345`,
          }),
        (err) => err instanceof BankingError && err.code === "INVALID_PIN" && err.status === 401
      );
    }

    // 5th wrong attempt triggers 15-minute lockout (423)
    await assert.rejects(
      () =>
        executeTransfer({
          userId,
          bankCode: "058",
          accountNumber: "0123456789",
          recipientName: "CHINEDU OKAFOR",
          amountKobo: 100_000,
          narration: "Lunch split",
          pin: "9998",
          idempotencyKey: "trf_bad_5_12345",
        }),
      (err) => err instanceof BankingError && err.code === "PIN_LOCKED" && err.status === 423
    );

    // Even correct PIN is blocked while locked
    await assert.rejects(
      () =>
        executeTransfer({
          userId,
          bankCode: "058",
          accountNumber: "0123456789",
          recipientName: "CHINEDU OKAFOR",
          amountKobo: 100_000,
          narration: "Lunch split",
          pin: "7391",
          idempotencyKey: "trf_after_lock_12345",
        }),
      (err) => err instanceof BankingError && err.code === "PIN_LOCKED" && err.status === 423
    );
  });

  it("enforces idempotency on deposits and NIP transfers while keeping double-entry balanced", async () => {
    await setWalletPin(userId, "7391");

    const dep1 = await depositToWallet({
      userId,
      amountKobo: 20_000 * 100,
      senderName: "Parent Allowance",
      narration: "Monthly upkeep",
      idempotencyKey: "dep_idem_0001",
    });
    assert.equal(dep1.idempotentReplay, false);
    assert.equal(dep1.snapshot.account.balanceKobo, 70_000 * 100);

    // Replay same idempotencyKey: must not double-credit
    const dep2 = await depositToWallet({
      userId,
      amountKobo: 20_000 * 100,
      senderName: "Parent Allowance",
      narration: "Monthly upkeep",
      idempotencyKey: "dep_idem_0001",
    });
    assert.equal(dep2.idempotentReplay, true);
    assert.equal(dep2.transaction.id, dep1.transaction.id);
    assert.equal(dep2.snapshot.account.balanceKobo, 70_000 * 100);

    const amountKobo = 10_000 * 100;
    const expectedFee = calculateNipFeeKobo(amountKobo);
    const trf1 = await executeTransfer({
      userId,
      bankCode: "058",
      accountNumber: "0123456789",
      recipientName: "CHINEDU OKAFOR",
      amountKobo,
      narration: "Textbooks and printing",
      pin: "7391",
      idempotencyKey: "trf_idem_0001",
    });
    assert.equal(trf1.idempotentReplay, false);
    assert.equal(trf1.transaction.feeKobo, expectedFee);
    assert.equal(trf1.snapshot.account.balanceKobo, 70_000 * 100 - amountKobo - expectedFee);
    assert.equal(trf1.snapshot.ledgerBalanced, true);

    // Replay same transfer key: must not double-debit
    const trf2 = await executeTransfer({
      userId,
      bankCode: "058",
      accountNumber: "0123456789",
      recipientName: "CHINEDU OKAFOR",
      amountKobo,
      narration: "Textbooks and printing",
      pin: "7391",
      idempotencyKey: "trf_idem_0001",
    });
    assert.equal(trf2.idempotentReplay, true);
    assert.equal(trf2.snapshot.account.balanceKobo, trf1.snapshot.account.balanceKobo);
  });

  it("intercepts high-risk scam transfers with 409 SCAM_RISK_WARNING until explicitly confirmed", async () => {
    await setWalletPin(userId, "7391");

    await assert.rejects(
      () =>
        executeTransfer({
          userId,
          bankCode: "090004",
          accountNumber: "8123456789",
          recipientName: "CRYPTO DOUBLE INVESTMENT",
          amountKobo: 500_000,
          narration: "Urgent guaranteed 100% return investment send OTP now",
          pin: "7391",
          idempotencyKey: "trf_scam_0001",
        }),
      (err) => err instanceof BankingError && err.status === 409 && err.code === "SCAM_RISK_WARNING"
    );

    // Confirming high risk proceeds cleanly
    const confirmed = await executeTransfer({
      userId,
      bankCode: "090004",
      accountNumber: "8123456789",
      recipientName: "CRYPTO DOUBLE INVESTMENT",
      amountKobo: 500_000,
      narration: "Urgent guaranteed 100% return investment send OTP now",
      pin: "7391",
      idempotencyKey: "trf_scam_0001",
      confirmHighRisk: true,
    });
    assert.equal(confirmed.transaction.scamRiskLevel, "High");
    assert.equal(confirmed.snapshot.ledgerBalanced, true);
  });

  it("fulfills prepaid electricity bills with a formatted 20-digit STS token", async () => {
    await setWalletPin(userId, "7391");

    const res = await payBill({
      userId,
      category: "ELECTRICITY",
      provider: "IKEDC Prepaid",
      customerRef: "45021983741",
      amountKobo: 5_000 * 100,
      pin: "7391",
      idempotencyKey: "bill_elec_0001",
    });

    assert.equal(res.transaction.type, "BILL_PAYMENT");
    assert.equal(res.transaction.budgetCategory, "Utilities");
    assert.match(res.transaction.token ?? "", /^\d{4}-\d{4}-\d{4}-\d{4}-\d{4}$/);
    assert.equal(res.snapshot.ledgerBalanced, true);
  });

  it("supports savings vaults, deposit auto-save %, lock enforcement, and flexible withdrawal", async () => {
    await setWalletPin(userId, "7391");

    const { vault: lockedVault } = await createSavingsVault({
      userId,
      name: "Semester Tuition",
      targetKobo: 100_000 * 100,
      lockDays: 30,
      autoSavePct: 10,
    });

    // Deposit ₦10,000 -> 10% (₦1,000) auto-saved into vault
    const dep = await depositToWallet({
      userId,
      amountKobo: 10_000 * 100,
      senderName: "Freelance Client",
      narration: "Design milestone",
      idempotencyKey: "dep_autosave_0001",
    });
    const updatedLocked = dep.snapshot.vaults.find((v) => v.id === lockedVault.id);
    assert.equal(updatedLocked?.balanceKobo, 1_000 * 100);
    assert.equal(dep.snapshot.account.balanceKobo, 59_000 * 100);
    assert.equal(dep.snapshot.ledgerBalanced, true);

    // Locked vault blocks early withdrawal
    await assert.rejects(
      () =>
        withdrawSavingsVault({
          userId,
          vaultId: lockedVault.id,
          amountKobo: 500 * 100,
          pin: "7391",
          idempotencyKey: "vlt_wd_locked_0001",
        }),
      (err) => err instanceof BankingError && err.status === 403 && err.code === "VAULT_LOCKED"
    );

    // Flexible vault (lockDays = 0) allows funding and withdrawal
    const { vault: flexVault } = await createSavingsVault({
      userId,
      name: "Flex Pocket",
      targetKobo: 20_000 * 100,
      lockDays: 0,
      autoSavePct: 0,
    });

    const funded = await fundSavingsVault({
      userId,
      vaultId: flexVault.id,
      amountKobo: 5_000 * 100,
      pin: "7391",
      idempotencyKey: "vlt_fund_0001",
    });
    assert.equal(funded.snapshot.account.balanceKobo, 54_000 * 100);

    const withdrawn = await withdrawSavingsVault({
      userId,
      vaultId: flexVault.id,
      amountKobo: 2_000 * 100,
      pin: "7391",
      idempotencyKey: "vlt_wd_flex_0001",
    });
    assert.equal(withdrawn.snapshot.account.balanceKobo, 56_000 * 100);
    assert.equal(withdrawn.snapshot.ledgerBalanced, true);
  });

  it("enforces CBN Tier 1 daily limit and raises limits on BVN/NIN KYC upgrades", async () => {
    await setWalletPin(userId, "7391");

    await depositToWallet({
      userId,
      amountKobo: 100_000 * 100,
      senderName: "Scholarship",
      narration: "Grant inflow",
      idempotencyKey: "dep_kyc_0001",
    });

    await assert.rejects(
      () =>
        executeTransfer({
          userId,
          bankCode: "044",
          accountNumber: "0123456789",
          recipientName: "AMINA BELLO",
          amountKobo: 60_000 * 100,
          narration: "Laptop purchase",
          pin: "7391",
          idempotencyKey: "trf_tier1_exceed_0001",
        }),
      (err) => err instanceof BankingError && err.status === 403 && err.code === "DAILY_LIMIT_EXCEEDED"
    );

    const tier2 = await upgradeKycTier({ userId, idType: "BVN", idNumber: "22345678901" });
    assert.equal(tier2.account.kycTier, "TIER_2");
    assert.equal(tier2.account.bvnVerified, true);
    assert.equal(tier2.account.bvnLast4, "8901");

    // Now ₦60,000 transfer succeeds under Tier 2 (₦200,000 daily limit)
    const okTrf = await executeTransfer({
      userId,
      bankCode: "044",
      accountNumber: "0123456789",
      recipientName: "AMINA BELLO",
      amountKobo: 60_000 * 100,
      narration: "Laptop purchase",
      pin: "7391",
      idempotencyKey: "trf_tier2_ok_0001",
    });
    assert.equal(okTrf.transaction.status, "COMPLETED");
    assert.equal(okTrf.snapshot.ledgerBalanced, true);

    const tier3 = await upgradeKycTier({ userId, idType: "NIN", idNumber: "19876543210" });
    assert.equal(tier3.account.kycTier, "TIER_3");
    assert.equal(tier3.account.ninVerified, true);
    assert.equal(tier3.account.maxBalanceKobo, null);
  });

  it("resolves Nigerian bank account names deterministically in sandbox Name Enquiry", async () => {
    const a = await bankingProvider.resolveAccountName("058", "0123456789");
    const b = await bankingProvider.resolveAccountName("058", "0123456789");
    assert.ok(a);
    assert.equal(a.verified, true);
    assert.equal(a.accountName, b?.accountName);
    assert.equal(await bankingProvider.resolveAccountName("058", "123"), null);
  });
});
