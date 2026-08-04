/**
 * Phase 3.1 — Retry/backoff policy, separate from route fallback.
 *
 * Retries happen on the SAME route and only for error classes that can
 * plausibly recover (rate limits, timeouts, network and provider 5xx).
 * Non-retryable errors (auth, invalid request, model unavailable, policy,
 * malformed/validation failures) move directly to fallback. The wait is
 * exponential with a cap, an optional jitter, and honors Retry-After.
 */

import type { ProviderErrorClass } from "../providers/types.ts";

export const RETRYABLE_ERROR_CLASSES: ReadonlySet<ProviderErrorClass> = new Set([
  "RATE_LIMIT",
  "TIMEOUT",
  "NETWORK_ERROR",
  "PROVIDER_ERROR",
]);

export function isRetryableErrorClass(code: ProviderErrorClass): boolean {
  return RETRYABLE_ERROR_CLASSES.has(code);
}

export interface RetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxRetries: 2,
  baseDelayMs: 500,
  maxDelayMs: 5000,
  jitterMs: 250,
};

/** Maximum wait honored from a Retry-After header. */
export const MAX_RETRY_AFTER_MS = 30_000;

export function backoffDelayMs(
  policy: RetryPolicy,
  attempt: number,
  retryAfterSeconds?: number
): number {
  if (typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    return Math.min(Math.round(retryAfterSeconds * 1000), MAX_RETRY_AFTER_MS);
  }
  const exponential = policy.baseDelayMs * 2 ** Math.max(0, attempt);
  const capped = Math.min(exponential, policy.maxDelayMs);
  const jitter = policy.jitterMs > 0 ? Math.round(Math.random() * policy.jitterMs) : 0;
  return capped + jitter;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function parseRetryAfterSeconds(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string") {
    const seconds = Number(value.trim());
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
  }
  return undefined;
}
