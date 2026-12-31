interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 5000;

export interface RateLimitOptions {
  /** Logical route identifier (e.g. "chat", "scam-check") */
  namespace: string;
  /** Maximum requests allowed within the window */
  limit: number;
  /** Window duration in milliseconds */
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

export function getClientIdentifier(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim() || "unknown";
  }
  return req.headers.get("x-real-ip")?.trim() || "local";
}

function pruneExpired(now: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) {
      buckets.delete(key);
    }
  }
}

/**
 * Lightweight fixed-window in-memory rate limiter.
 * Protects single-instance deployments and each serverless warm isolate.
 * Swap with a shared store (e.g. Upstash Redis) for strict multi-region enforcement.
 */
export function checkRateLimit(
  clientId: string,
  options: RateLimitOptions,
  now: number = Date.now()
): RateLimitResult {
  pruneExpired(now);

  const key = `${options.namespace}:${clientId}`;
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    const resetAt = now + options.windowMs;
    buckets.set(key, { count: 1, resetAt });
    return {
      allowed: true,
      limit: options.limit,
      remaining: Math.max(0, options.limit - 1),
      resetAt,
      retryAfterSeconds: 0,
    };
  }

  existing.count += 1;
  buckets.set(key, existing);

  const allowed = existing.count <= options.limit;
  const remaining = Math.max(0, options.limit - existing.count);
  const retryAfterSeconds = allowed
    ? 0
    : Math.max(1, Math.ceil((existing.resetAt - now) / 1000));

  return {
    allowed,
    limit: options.limit,
    remaining,
    resetAt: existing.resetAt,
    retryAfterSeconds,
  };
}

export function applyRateLimit(
  req: Request,
  options: RateLimitOptions
): Response | null {
  const result = checkRateLimit(getClientIdentifier(req), options);
  if (result.allowed) {
    return null;
  }

  return buildRateLimitResponse(result);
}

function buildRateLimitResponse(result: RateLimitResult): Response {
  return Response.json(
    {
      error: "Too many requests. Please slow down and try again shortly.",
      retryAfterSeconds: result.retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(result.retryAfterSeconds),
        "X-RateLimit-Limit": String(result.limit),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(Math.ceil(result.resetAt / 1000)),
      },
    }
  );
}

/**
 * Distributed Upstash Redis rate limiter (Stage 3 production).
 * Uses atomic Redis REST pipeline (`INCR` + `PEXPIRE NX`) when
 * `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set,
 * and falls back seamlessly to the local in-memory limiter otherwise.
 */
export async function applyDistributedRateLimit(
  req: Request,
  options: RateLimitOptions
): Promise<Response | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!url || !token) {
    return applyRateLimit(req, options);
  }

  const clientId = getClientIdentifier(req);
  const windowBucket = Math.floor(Date.now() / options.windowMs);
  const redisKey = `atlas:rl:${options.namespace}:${clientId}:${windowBucket}`;

  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        ["INCR", redisKey],
        ["PEXPIRE", redisKey, options.windowMs, "NX"],
      ]),
      cache: "no-store",
    });

    if (!res.ok) {
      return applyRateLimit(req, options);
    }

    const data = (await res.json()) as Array<{ result?: number }>;
    const count = Number(data?.[0]?.result ?? 1);
    const resetAt = (windowBucket + 1) * options.windowMs;
    const allowed = count <= options.limit;

    if (allowed) {
      return null;
    }

    return buildRateLimitResponse({
      allowed: false,
      limit: options.limit,
      remaining: 0,
      resetAt,
      retryAfterSeconds: Math.max(1, Math.ceil((resetAt - Date.now()) / 1000)),
    });
  } catch {
    return applyRateLimit(req, options);
  }
}
