import {
  sandboxBankingProvider,
  type BankingProviderAdapter,
} from "../baas-adapter.ts";
import { AnchorBaasAdapter } from "./anchor.ts";
import { BlocBaasAdapter } from "./bloc.ts";
import { MonnifyBaasAdapter } from "./monnify.ts";
import { getFirebaseProjectId, isStrictAuthMode } from "../auth.ts";

export interface RuntimeBankingMode {
  storage: "postgres" | "memory";
  provider: "sandbox" | "monnify" | "anchor" | "bloc";
  configuredProvider: string;
  billsProvider: "vtpass" | "sandbox";
  kycProvider: "dojah" | "monnify" | "sandbox";
  authMode: "firebase-jwt-strict" | "firebase-jwt-optional" | "sandbox-header";
  rateLimitStore: "upstash-redis" | "memory";
  webhooksConfigured: boolean;
}

/**
 * Selects the active Nigerian BaaS rail from environment variables:
 * - BAAS_PROVIDER=monnify + MONNIFY_API_KEY/SECRET_KEY/CONTRACT_CODE -> MonnifyBaasAdapter
 * - BAAS_PROVIDER=anchor + ANCHOR_API_KEY -> AnchorBaasAdapter
 * - BAAS_PROVIDER=bloc + BLOC_SECRET_KEY -> BlocBaasAdapter
 * - Otherwise -> SandboxBaasAdapter (zero-config safe fallback)
 */
export function getBankingProvider(): BankingProviderAdapter {
  const configured = (process.env.BAAS_PROVIDER || "sandbox").toLowerCase().trim();

  if (
    configured === "monnify" &&
    process.env.MONNIFY_API_KEY?.trim() &&
    process.env.MONNIFY_SECRET_KEY?.trim() &&
    process.env.MONNIFY_CONTRACT_CODE?.trim()
  ) {
    return new MonnifyBaasAdapter({
      apiKey: process.env.MONNIFY_API_KEY.trim(),
      secretKey: process.env.MONNIFY_SECRET_KEY.trim(),
      contractCode: process.env.MONNIFY_CONTRACT_CODE.trim(),
      billsFallback: (p) => sandboxBankingProvider.fulfillBillPayment(p),
      kycFallback: (t, n) => sandboxBankingProvider.verifyIdentity(t, n),
    });
  }

  if (configured === "anchor" && process.env.ANCHOR_API_KEY?.trim()) {
    return new AnchorBaasAdapter({
      apiKey: process.env.ANCHOR_API_KEY.trim(),
      billsFallback: (p) => sandboxBankingProvider.fulfillBillPayment(p),
      kycFallback: (t, n) => sandboxBankingProvider.verifyIdentity(t, n),
    });
  }

  if (configured === "bloc" && process.env.BLOC_SECRET_KEY?.trim()) {
    return new BlocBaasAdapter({
      secretKey: process.env.BLOC_SECRET_KEY.trim(),
      billsFallback: (p) => sandboxBankingProvider.fulfillBillPayment(p),
      kycFallback: (t, n) => sandboxBankingProvider.verifyIdentity(t, n),
    });
  }

  return sandboxBankingProvider;
}

/**
 * Exposes safe, non-secret Stage 3 production readiness status for the /wallet UI.
 */
export function getRuntimeBankingMode(): RuntimeBankingMode {
  const provider = getBankingProvider();
  const hasPg = Boolean(process.env.DATABASE_URL?.trim());
  const hasVtpass = Boolean(
    process.env.VTPASS_API_KEY?.trim() && process.env.VTPASS_SECRET_KEY?.trim()
  );
  const hasDojah = Boolean(
    process.env.DOJAH_APP_ID?.trim() && process.env.DOJAH_SECRET_KEY?.trim()
  );
  const hasRedis = Boolean(
    process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim()
  );
  const hasWebhookSecret = Boolean(
    process.env.MONNIFY_SECRET_KEY?.trim() ||
      process.env.ANCHOR_WEBHOOK_SECRET?.trim() ||
      process.env.BLOC_WEBHOOK_SECRET?.trim() ||
      process.env.BAAS_WEBHOOK_SECRET?.trim()
  );

  const authMode: RuntimeBankingMode["authMode"] = isStrictAuthMode()
    ? "firebase-jwt-strict"
    : getFirebaseProjectId()
      ? "firebase-jwt-optional"
      : "sandbox-header";

  const kycProvider: RuntimeBankingMode["kycProvider"] = hasDojah
    ? "dojah"
    : provider.providerName === "monnify"
      ? "monnify"
      : "sandbox";

  return {
    storage: hasPg ? "postgres" : "memory",
    provider: provider.providerName === "safehaven" ? "sandbox" : provider.providerName,
    configuredProvider: (process.env.BAAS_PROVIDER || "sandbox").toLowerCase().trim(),
    billsProvider: hasVtpass ? "vtpass" : "sandbox",
    kycProvider,
    authMode,
    rateLimitStore: hasRedis ? "upstash-redis" : "memory",
    webhooksConfigured: hasWebhookSecret,
  };
}
