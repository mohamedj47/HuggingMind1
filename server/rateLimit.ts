import type { NextFunction, Request, Response } from "express";

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  scope: "local-memory" | "distributed";
}

export interface RateLimitStore {
  readonly isDistributed: boolean;
  readonly scopeName: "local-memory" | "distributed";
  consume(
    key: string,
    windowMs: number,
    max: number
  ): Promise<RateLimitDecision> | RateLimitDecision;
}

/**
 * In-memory rate limit store suitable for local development and single-instance Node servers.
 * Note: In Serverless deployments (e.g. Vercel Functions), memory is isolated per warm instance
 * and resets on cold starts. Implement `RateLimitStore` with a shared backend (e.g. Redis/KV/DB)
 * when cross-instance global enforcement is required.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  public readonly isDistributed = false;
  public readonly scopeName = "local-memory" as const;
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  private readonly maxTrackedKeys: number;

  constructor(maxTrackedKeys = 5000) {
    this.maxTrackedKeys = maxTrackedKeys;
  }

  public consume(key: string, windowMs: number, max: number): RateLimitDecision {
    const now = Date.now();
    if (this.buckets.size > this.maxTrackedKeys) {
      for (const [k, v] of this.buckets.entries()) {
        if (v.resetAt <= now) {
          this.buckets.delete(k);
        }
      }
    }

    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return {
        allowed: true,
        limit: max,
        remaining: Math.max(0, max - 1),
        retryAfterSeconds: 0,
        scope: this.scopeName,
      };
    }

    if (existing.count >= max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      return {
        allowed: false,
        limit: max,
        remaining: 0,
        retryAfterSeconds,
        scope: this.scopeName,
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      limit: max,
      remaining: Math.max(0, max - existing.count),
      retryAfterSeconds: 0,
      scope: this.scopeName,
    };
  }
}

export interface CreateRateLimiterOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
  store?: RateLimitStore;
}

function resolveClientIdentifier(req: Request): string {
  let rawIp = "";
  try {
    rawIp = (req.ip || "").trim();
  } catch {
    rawIp = "";
  }
  if (!rawIp) {
    const forwardedHeader = req.headers?.["x-forwarded-for"];
    const firstForwarded = Array.isArray(forwardedHeader)
      ? forwardedHeader[0]
      : typeof forwardedHeader === "string"
        ? forwardedHeader.split(",")[0]
        : "";
    rawIp = (firstForwarded || req.socket?.remoteAddress || "").trim();
  }
  if (!rawIp) {
    return "local";
  }
  return rawIp.startsWith("::ffff:") ? rawIp.slice("::ffff:".length) : rawIp;
}

export function createRateLimiter(options: CreateRateLimiterOptions) {
  const store = options.store ?? new MemoryRateLimitStore();

  return async (req: Request, res: Response, next: NextFunction) => {
    const clientIp = resolveClientIdentifier(req);
    const key = `${options.keyPrefix}:${clientIp}`;

    try {
      const decision = await store.consume(key, options.windowMs, options.max);
      res.setHeader("X-RateLimit-Limit", String(decision.limit));
      res.setHeader("X-RateLimit-Remaining", String(decision.remaining));
      res.setHeader("X-RateLimit-Scope", decision.scope);

      if (!decision.allowed) {
        res.setHeader("Retry-After", String(decision.retryAfterSeconds));
        return res.status(429).json({
          error: "Too many requests. Please wait a moment and try again.",
          retryAfterSeconds: decision.retryAfterSeconds,
        });
      }

      return next();
    } catch {
      // Fail-open safely if an external rate limit store experiences a transient outage
      res.setHeader("X-RateLimit-Limit", String(options.max));
      res.setHeader("X-RateLimit-Scope", "degraded-bypass");
      return next();
    }
  };
}
