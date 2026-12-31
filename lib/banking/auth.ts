import { createVerify } from "node:crypto";
import { BankingError } from "./errors.ts";

const GOOGLE_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

interface CachedCerts {
  certs: Record<string, string>;
  expiresAt: number;
}

interface FirebaseJwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

export interface VerifiedFirebaseClaims {
  sub: string;
  aud: string;
  iss: string;
  exp: number;
  iat: number;
  auth_time?: number;
  email?: string;
  name?: string;
}

export interface BankingCaller {
  userId: string;
  holderName: string;
  email?: string;
  authVerified: boolean;
}

let certCache: CachedCerts | null = null;

function decodeBase64UrlJson<T>(segment: string): T {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
  return JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as T;
}

function decodeBase64UrlBuffer(segment: string): Buffer {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
  return Buffer.from(padded, "base64");
}

function parseMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = cacheControl.match(/max-age=(\d+)/i);
  return match ? Math.max(60, Number(match[1])) : 3600;
}

async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && certCache && certCache.expiresAt > now) {
    return certCache.certs;
  }

  const res = await fetch(GOOGLE_CERTS_URL, { cache: "no-store" });
  if (!res.ok) {
    throw new BankingError(
      "Unable to reach Firebase certificate authority to verify session.",
      503,
      "AUTH_CERTS_UNAVAILABLE"
    );
  }

  const certs = (await res.json()) as Record<string, string>;
  const maxAge = parseMaxAgeSeconds(res.headers.get("cache-control"));
  certCache = {
    certs,
    expiresAt: now + maxAge * 1000,
  };
  return certs;
}

export function getFirebaseProjectId(): string | null {
  const id =
    process.env.FIREBASE_ADMIN_PROJECT_ID?.trim() ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() ||
    "";
  return id || null;
}

export function isStrictAuthMode(): boolean {
  if (process.env.REQUIRE_FIREBASE_AUTH === "true") return true;
  const provider = (process.env.BAAS_PROVIDER || "sandbox").toLowerCase().trim();
  return provider !== "sandbox" && Boolean(getFirebaseProjectId());
}

/**
 * Cryptographically verifies a Firebase Auth ID token (RS256) against Google's
 * rotating public X.509 certificates (or an injected certificate map for testing).
 */
export async function verifyFirebaseIdToken(
  token: string,
  options?: {
    projectId?: string;
    publicKeysOverride?: Record<string, string>;
    nowSeconds?: number;
  }
): Promise<VerifiedFirebaseClaims> {
  const projectId = options?.projectId || getFirebaseProjectId();
  if (!projectId) {
    throw new BankingError(
      "Firebase project ID is not configured on the server.",
      500,
      "AUTH_NOT_CONFIGURED"
    );
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new BankingError("Malformed Bearer token.", 401, "INVALID_TOKEN");
  }

  const [headerB64, payloadB64, sigB64] = parts;
  let header: FirebaseJwtHeader;
  let payload: VerifiedFirebaseClaims;

  try {
    header = decodeBase64UrlJson<FirebaseJwtHeader>(headerB64);
    payload = decodeBase64UrlJson<VerifiedFirebaseClaims>(payloadB64);
  } catch {
    throw new BankingError("Unable to decode Bearer token.", 401, "INVALID_TOKEN");
  }

  if (header.alg !== "RS256" || !header.kid) {
    throw new BankingError("Unsupported JWT signing algorithm.", 401, "INVALID_TOKEN");
  }

  let cert = options?.publicKeysOverride?.[header.kid];
  if (!cert && !options?.publicKeysOverride) {
    let certs = await fetchGooglePublicCerts(false);
    cert = certs[header.kid];
    if (!cert) {
      certs = await fetchGooglePublicCerts(true);
      cert = certs[header.kid];
    }
  }

  if (!cert) {
    throw new BankingError("Unknown Firebase signing key ID.", 401, "INVALID_TOKEN");
  }

  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const signatureValid = verifier.verify(cert, decodeBase64UrlBuffer(sigB64));
  if (!signatureValid) {
    throw new BankingError("Invalid Bearer token signature.", 401, "INVALID_TOKEN");
  }

  const nowSec = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;

  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new BankingError("Session token has expired. Please sign in again.", 401, "TOKEN_EXPIRED");
  }
  if (typeof payload.iat !== "number" || payload.iat > nowSec + 300) {
    throw new BankingError("Token issued-at timestamp is invalid.", 401, "INVALID_TOKEN");
  }
  if (typeof payload.auth_time === "number" && payload.auth_time > nowSec + 300) {
    throw new BankingError("Token auth_time claim is invalid.", 401, "INVALID_TOKEN");
  }
  if (payload.aud !== projectId || payload.iss !== expectedIssuer) {
    throw new BankingError("Token audience or issuer mismatch.", 401, "INVALID_TOKEN");
  }
  if (!payload.sub || typeof payload.sub !== "string" || payload.sub.length > 128) {
    throw new BankingError("Token subject (UID) is missing or invalid.", 401, "INVALID_TOKEN");
  }

  return payload;
}

/**
 * Resolves the caller identity for banking API routes.
 *
 * - If an `Authorization: Bearer <firebaseIdToken>` header is present, it is ALWAYS
 *   cryptographically verified (never silently ignored).
 * - In Stage 3 live mode (`BAAS_PROVIDER !== "sandbox"` or `REQUIRE_FIREBASE_AUTH=true`),
 *   unauthenticated header-only calls are rejected with 401.
 * - In Sandbox mode without a Bearer token, falls back to scoped `x-atlas-user-id`.
 */
export async function resolveBankingCaller(
  req: Request,
  options?: {
    projectId?: string;
    publicKeysOverride?: Record<string, string>;
    nowSeconds?: number;
  }
): Promise<BankingCaller> {
  const authHeader = req.headers.get("authorization")?.trim();

  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new BankingError("Bearer token is empty.", 401, "INVALID_TOKEN");
    }

    const claims = await verifyFirebaseIdToken(token, options);
    const headerName = req.headers.get("x-atlas-user-name")?.trim();
    const holderName =
      (claims.name || headerName || claims.email?.split("@")[0] || "Atlas Scholar").slice(0, 80);

    return {
      userId: claims.sub,
      holderName,
      email: claims.email,
      authVerified: true,
    };
  }

  if (isStrictAuthMode()) {
    throw new BankingError(
      "Verified Firebase sign-in is required for live banking operations.",
      401,
      "AUTH_REQUIRED"
    );
  }

  const rawUserId = req.headers.get("x-atlas-user-id")?.trim() || "guest_default";
  const safeUserId = rawUserId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "guest_default";

  const rawName = req.headers.get("x-atlas-user-name")?.trim() || "Atlas Scholar";
  const holderName = rawName.slice(0, 80) || "Atlas Scholar";

  return { userId: safeUserId, holderName, authVerified: false };
}
