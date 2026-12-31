/**
 * Resolves the caller identity for banking API routes.
 *
 * Stage 2 (Sandbox): Reads scoped user ID from `x-atlas-user-id` (Firebase UID or guest session ID).
 * Stage 3 (Live): Replace/augment with `firebase-admin` `getAuth().verifyIdToken(bearerToken)`
 * so the server cryptographically verifies every request before touching real funds.
 */
export function resolveBankingCaller(req: Request): {
  userId: string;
  holderName: string;
} {
  const rawUserId = req.headers.get("x-atlas-user-id")?.trim() || "guest_default";
  const safeUserId = rawUserId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "guest_default";

  const rawName = req.headers.get("x-atlas-user-name")?.trim() || "Atlas Scholar";
  const holderName = rawName.slice(0, 80) || "Atlas Scholar";

  return { userId: safeUserId, holderName };
}
