import { z } from "zod";

const pinField = z
  .string()
  .regex(/^\d{4}$/, "Transaction PIN must be exactly 4 digits.");

const koboAmountField = z
  .number()
  .int("Amount must be an integer in kobo.")
  .positive("Amount must be greater than zero.")
  .max(500_000_000, "Amount exceeds single-transaction ceiling (₦5,000,000).");

const idempotencyKeyField = z
  .string()
  .trim()
  .min(8, "Idempotency key is required.")
  .max(128, "Idempotency key is too long.");

export const setPinSchema = z.object({
  pin: pinField,
  currentPin: pinField.optional(),
});

export const depositSchema = z.object({
  amountKobo: koboAmountField,
  senderName: z.string().trim().min(2).max(80).default("Sandbox NIP Inflow"),
  narration: z.string().trim().max(140).default("Wallet Top-Up"),
  idempotencyKey: idempotencyKeyField,
});

export const nameEnquirySchema = z.object({
  bankCode: z.string().trim().min(3).max(10),
  accountNumber: z
    .string()
    .regex(/^\d{10}$/, "NUBAN account number must be 10 digits."),
});

export const transferSchema = z.object({
  bankCode: z.string().trim().min(3).max(10),
  accountNumber: z
    .string()
    .regex(/^\d{10}$/, "NUBAN account number must be 10 digits."),
  recipientName: z.string().trim().min(2).max(100),
  amountKobo: koboAmountField,
  narration: z.string().trim().min(2, "Please enter a transfer narration.").max(140),
  pin: pinField,
  idempotencyKey: idempotencyKeyField,
  confirmHighRisk: z.boolean().optional().default(false),
});

export const billPaymentSchema = z.object({
  category: z.enum(["AIRTIME", "DATA", "ELECTRICITY", "CABLE"]),
  provider: z.string().trim().min(2).max(60),
  customerRef: z
    .string()
    .trim()
    .min(6, "Enter a valid phone, meter, or smartcard number.")
    .max(30),
  planName: z.string().trim().max(80).optional(),
  amountKobo: koboAmountField,
  pin: pinField,
  idempotencyKey: idempotencyKeyField,
});

export const createVaultSchema = z.object({
  action: z.literal("CREATE"),
  name: z.string().trim().min(2, "Vault name must be at least 2 characters.").max(60),
  targetKobo: koboAmountField,
  lockDays: z.number().int().min(0).max(365).default(30),
  autoSavePct: z.number().int().min(0).max(50).default(0),
});

export const fundVaultSchema = z.object({
  action: z.literal("FUND"),
  vaultId: z.string().trim().min(4),
  amountKobo: koboAmountField,
  pin: pinField,
  idempotencyKey: idempotencyKeyField,
});

export const withdrawVaultSchema = z.object({
  action: z.literal("WITHDRAW"),
  vaultId: z.string().trim().min(4),
  amountKobo: koboAmountField,
  pin: pinField,
  idempotencyKey: idempotencyKeyField,
});

export const vaultActionSchema = z.discriminatedUnion("action", [
  createVaultSchema,
  fundVaultSchema,
  withdrawVaultSchema,
]);

export const kycUpgradeSchema = z.object({
  idType: z.enum(["BVN", "NIN"]),
  idNumber: z
    .string()
    .regex(/^\d{11}$/, "BVN and NIN must be exactly 11 digits."),
});
