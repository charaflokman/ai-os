import type { AccountResource, QuotaSnapshot } from "./types.ts";
import { nowIso } from "./ids.ts";

export interface RateLimitHeaderPattern {
  requestsRemaining: string;
  tokensRemaining: string;
  requestsLimit: string;
  tokensLimit: string;
  reset: string;
}

const PROVIDER_HEADER_PATTERNS: Record<string, RateLimitHeaderPattern> = {
  google_gemini: {
    requestsRemaining: "x-ratelimit-remaining-requests",
    tokensRemaining: "x-ratelimit-remaining-tokens",
    requestsLimit: "x-ratelimit-limit-requests",
    tokensLimit: "x-ratelimit-limit-tokens",
    reset: "x-ratelimit-reset",
  },
  anthropic: {
    requestsRemaining: "anthropic-ratelimit-requests-remaining",
    tokensRemaining: "anthropic-ratelimit-tokens-remaining",
    requestsLimit: "anthropic-ratelimit-requests-limit",
    tokensLimit: "anthropic-ratelimit-tokens-limit",
    reset: "anthropic-ratelimit-reset",
  },
  openai: {
    requestsRemaining: "x-ratelimit-remaining-requests",
    tokensRemaining: "x-ratelimit-remaining-tokens",
    requestsLimit: "x-ratelimit-limit-requests",
    tokensLimit: "x-ratelimit-limit-tokens",
    reset: "x-ratelimit-reset",
  },
  openrouter: {
    requestsRemaining: "x-ratelimit-remaining-requests",
    tokensRemaining: "x-ratelimit-remaining-tokens",
    requestsLimit: "x-ratelimit-limit-requests",
    tokensLimit: "x-ratelimit-limit-tokens",
    reset: "x-ratelimit-reset",
  },
};

const PROVIDER_ALIASES: Record<string, string> = {
  openai: "openai",
  "mock-openai": "openai",
  anthropic: "anthropic",
  "mock-anthropic": "anthropic",
  gemini: "google_gemini",
  "mock-gemini": "google_gemini",
  google_gemini: "google_gemini",
  openrouter: "openrouter",
  "mock-openrouter": "openrouter",
};

function lookupHeader(providerId: string): RateLimitHeaderPattern | undefined {
  const key = PROVIDER_ALIASES[providerId.toLowerCase()];
  return key ? PROVIDER_HEADER_PATTERNS[key] : undefined;
}

export class QuotaManager {
  updateFromHeaders(
    account: AccountResource,
    providerId: string,
    headers: Record<string, string>,
    capturedAt = new Date()
  ): AccountResource {
    const pattern = lookupHeader(providerId);
    if (!pattern) return account;

    const lowerHeaders: Record<string, string> = {};
    for (const [key, val] of Object.entries(headers)) {
      lowerHeaders[key.toLowerCase()] = val;
    }

    const requestsRemainingStr = lowerHeaders[pattern.requestsRemaining];
    const tokensRemainingStr = lowerHeaders[pattern.tokensRemaining];
    const requestsLimitStr = lowerHeaders[pattern.requestsLimit];
    const tokensLimitStr = lowerHeaders[pattern.tokensLimit];
    const resetStr = lowerHeaders[pattern.reset];

    if (!requestsRemainingStr && !tokensRemainingStr && !resetStr) return account;

    const parsedRequestsRemaining = requestsRemainingStr ? parseInt(requestsRemainingStr, 10) : NaN;
    const parsedTokensRemaining = tokensRemainingStr ? parseInt(tokensRemainingStr, 10) : NaN;
    const parsedRequestsLimit = requestsLimitStr ? parseInt(requestsLimitStr, 10) : NaN;
    const parsedTokensLimit = tokensLimitStr ? parseInt(tokensLimitStr, 10) : NaN;

    const currentQuota = account.quota;
    const resetAt = this.parseResetHeader(resetStr, capturedAt);
    const oldResetAt = currentQuota?.resetAt;

    return {
      ...account,
      quota: {
        quotaSnapshotId: currentQuota?.quotaSnapshotId ?? `quota_${account.accountResourceId}`,
        providerId: account.providerId,
        accountResourceId: account.accountResourceId,
        capturedAt: nowIso(),
        rpmLimit: Number.isFinite(parsedRequestsLimit) ? Math.max(0, parsedRequestsLimit) : (currentQuota?.rpmLimit ?? 0),
        tpmLimit: Number.isFinite(parsedTokensLimit) ? Math.max(0, parsedTokensLimit) : (currentQuota?.tpmLimit ?? 0),
        rpdLimit: currentQuota?.rpdLimit ?? 0,
        rpmRemaining: Number.isFinite(parsedRequestsRemaining) ? Math.max(0, parsedRequestsRemaining) : (currentQuota?.rpmRemaining ?? 0),
        tpmRemaining: Number.isFinite(parsedTokensRemaining) ? Math.max(0, parsedTokensRemaining) : (currentQuota?.tpmRemaining ?? 0),
        rpdRemaining: currentQuota?.rpdRemaining ?? 0,
        creditsRemaining: currentQuota?.creditsRemaining ?? null,
        resetAt: resetAt ?? oldResetAt ?? new Date(capturedAt.getTime() + 3600000).toISOString(),
        source: "api",
        confidence: (Number.isFinite(parsedTokensRemaining) && Number.isFinite(parsedRequestsRemaining)) ? "high" : "medium",
      },
    };
  }

  updateFromCreditBalance(
    account: AccountResource,
    creditsRemaining: number,
    capturedAt = new Date()
  ): AccountResource {
    const currentQuota = account.quota;
    return {
      ...account,
      quota: {
        quotaSnapshotId: currentQuota?.quotaSnapshotId ?? `quota_${account.accountResourceId}`,
        providerId: account.providerId,
        accountResourceId: account.accountResourceId,
        capturedAt: nowIso(),
        rpmLimit: currentQuota?.rpmLimit ?? 0,
        tpmLimit: currentQuota?.tpmLimit ?? 0,
        rpdLimit: currentQuota?.rpdLimit ?? 0,
        rpmRemaining: currentQuota?.rpmRemaining ?? 0,
        tpmRemaining: currentQuota?.tpmRemaining ?? 0,
        rpdRemaining: currentQuota?.rpdRemaining ?? 0,
        creditsRemaining,
        resetAt: currentQuota?.resetAt ?? new Date(capturedAt.getTime() + 3600000).toISOString(),
        source: "api",
        confidence: creditsRemaining >= 0 ? "high" : "medium",
      },
    };
  }

  getTimeUntilReset(quota: QuotaSnapshot, at = new Date()): number {
    const resetTime = new Date(quota.resetAt).getTime();
    const now = at.getTime();
    if (resetTime <= now) return 0;
    return resetTime - now;
  }

  shouldBackoff(quota: QuotaSnapshot, at = new Date()): boolean {
    if (quota.creditsRemaining !== null && quota.creditsRemaining <= 0) return true;
    if (quota.tpmRemaining <= 0 || quota.rpmRemaining <= 0 || quota.rpdRemaining <= 0) {
      const timeToReset = this.getTimeUntilReset(quota, at);
      if (timeToReset > 0) return true;
    }
    return false;
  }

  estimateWaitMs(quota: QuotaSnapshot, at = new Date()): number {
    const tokenQuotaOk = quota.tpmRemaining > 0 && quota.rpmRemaining > 0 && quota.rpdRemaining > 0;
    if (tokenQuotaOk && (quota.creditsRemaining === null || quota.creditsRemaining > 0)) return 0;
    if (tokenQuotaOk && quota.creditsRemaining !== null && quota.creditsRemaining <= 0) return 1000;
    const timeToReset = this.getTimeUntilReset(quota, at);
    if (timeToReset <= 0) return 1000;
    return Math.min(timeToReset, 60000);
  }

  private parseResetHeader(resetStr: string | undefined, _capturedAt: Date): string | undefined {
    if (!resetStr) return undefined;
    const trimmed = resetStr.trim();

    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      const seconds = Number(trimmed);
      if (seconds < 0) return undefined;
      if (seconds <= 86400) {
        return new Date(_capturedAt.getTime() + seconds * 1000).toISOString();
      }
      return new Date(seconds * 1000).toISOString();
    }

    if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
      const parsed = new Date(trimmed);
      if (!isNaN(parsed.getTime())) return trimmed;
      return undefined;
    }

    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }

    return undefined;
  }
}
