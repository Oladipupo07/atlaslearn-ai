import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const WEAK_PINS = new Set([
  "0000",
  "1111",
  "2222",
  "3333",
  "4444",
  "5555",
  "6666",
  "7777",
  "8888",
  "9999",
  "1234",
  "4321",
  "2580",
  "0852",
]);

export const MAX_PIN_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes

export function isWeakPin(pin: string): boolean {
  return WEAK_PINS.has(pin);
}

/**
 * Hashes a 4-digit transaction PIN with a unique 16-byte salt using Node's scrypt.
 */
export function hashTransactionPin(pin: string): { hash: string; salt: string } {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(pin, salt, 64).toString("hex");
  return { hash: derived, salt };
}

/**
 * Constant-time PIN verification to prevent timing side-channel leaks.
 */
export function verifyTransactionPin(
  pin: string,
  expectedHash: string,
  salt: string
): boolean {
  if (!expectedHash || !salt) return false;
  const candidate = scryptSync(pin, salt, 64);
  const stored = Buffer.from(expectedHash, "hex");
  if (candidate.length !== stored.length) return false;
  return timingSafeEqual(candidate, stored);
}
