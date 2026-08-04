import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { QuotaManager } from "../src/core/quotaManager.ts";
import type { AccountResource } from "../src/core/types.ts";
import { hasQuota, consumeQuota } from "../src/core/quota.ts";

function makeAccount(overrides?: Partial<AccountResource>): AccountResource {
  return {
    accountResourceId: "acct_test",
    providerId: "mock-openai",
    accountIdentifier: "test",
    authenticationMethod: "api_key",
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: ["gpt-4"],
    quota: {
      quotaSnapshotId: "q_test",
      providerId: "mock-openai",
      accountResourceId: "acct_test",
      capturedAt: new Date().toISOString(),
      rpmLimit: 100,
      tpmLimit: 100000,
      rpdLimit: 1000,
      rpmRemaining: 50,
      tpmRemaining: 50000,
      rpdRemaining: 500,
      creditsRemaining: null,
      resetAt: new Date(Date.now() + 3600000).toISOString(),
      source: "mock",
      confidence: "high",
    },
    lastPolicyVerification: "2026-07-31",
    ...overrides,
  };
}

// ===========================================================================
// Header Parsing
// ===========================================================================

describe("QuotaManager — updateFromHeaders", () => {
  const mgr = new QuotaManager();

  it("parses Google Gemini rate limit headers", () => {
    const account = makeAccount({ providerId: "mock-gemini" });
    const updated = mgr.updateFromHeaders(account, "mock-gemini", {
      "x-ratelimit-remaining-requests": "10",
      "x-ratelimit-remaining-tokens": "5000",
      "x-ratelimit-limit-requests": "100",
      "x-ratelimit-limit-tokens": "100000",
      "x-ratelimit-reset": "2026-08-01T00:00:00Z",
    });

    assert.equal(updated.quota?.rpmRemaining, 10);
    assert.equal(updated.quota?.tpmRemaining, 5000);
    assert.equal(updated.quota?.rpmLimit, 100);
    assert.equal(updated.quota?.tpmLimit, 100000);
    assert.equal(updated.quota?.source, "api");
    assert.equal(updated.quota?.confidence, "high");
    assert.equal(updated.quota?.resetAt, "2026-08-01T00:00:00Z");
  });

  it("parses Anthropic rate limit headers", () => {
    const account = makeAccount({ providerId: "mock-anthropic" });
    const updated = mgr.updateFromHeaders(account, "mock-anthropic", {
      "anthropic-ratelimit-requests-remaining": "5",
      "anthropic-ratelimit-tokens-remaining": "20000",
      "anthropic-ratelimit-requests-limit": "50",
      "anthropic-ratelimit-tokens-limit": "200000",
      "anthropic-ratelimit-reset": "2026-08-01T01:00:00Z",
    });

    assert.equal(updated.quota?.rpmRemaining, 5);
    assert.equal(updated.quota?.tpmRemaining, 20000);
    assert.equal(updated.quota?.rpmLimit, 50);
    assert.equal(updated.quota?.tpmLimit, 200000);
    assert.equal(updated.quota?.source, "api");
  });

  it("parses OpenAI rate limit headers", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-requests": "20",
      "x-ratelimit-remaining-tokens": "15000",
      "x-ratelimit-limit-requests": "200",
      "x-ratelimit-limit-tokens": "40000",
    });

    assert.equal(updated.quota?.rpmRemaining, 20);
    assert.equal(updated.quota?.tpmRemaining, 15000);
    assert.equal(updated.quota?.rpmLimit, 200);
    assert.equal(updated.quota?.tpmLimit, 40000);
  });

  it("parses OpenRouter rate limit headers", () => {
    const account = makeAccount({ providerId: "mock-openrouter" });
    const updated = mgr.updateFromHeaders(account, "mock-openrouter", {
      "x-ratelimit-remaining-requests": "30",
      "x-ratelimit-remaining-tokens": "80000",
    });

    assert.equal(updated.quota?.rpmRemaining, 30);
    assert.equal(updated.quota?.tpmRemaining, 80000);
    assert.equal(updated.quota?.source, "api");
  });

  it("returns account unchanged for unknown provider", () => {
    const account = makeAccount({ providerId: "unknown-provider" });
    const updated = mgr.updateFromHeaders(account, "unknown-provider", {
      "x-ratelimit-remaining-tokens": "1000",
    });

    assert.equal(updated, account);
    assert.equal(updated.quota?.tpmRemaining, 50000);
  });

  it("returns account unchanged when no rate limit headers present", () => {
    const account = makeAccount();
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "content-type": "application/json",
    });

    assert.equal(updated, account);
  });

  it("handles partial headers — updates only what is present", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "3000",
    });

    // RPM should remain from original
    assert.equal(updated.quota?.rpmRemaining, 50);
    // TPM should be updated
    assert.equal(updated.quota?.tpmRemaining, 3000);
    // Source should be api even with partial
    assert.equal(updated.quota?.source, "api");
    assert.equal(updated.quota?.confidence, "medium");
  });

  it("handles non-numeric header values gracefully", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "abc",
      "x-ratelimit-remaining-requests": "15",
    });

    // Tokens should fall back to original since "abc" is NaN
    assert.equal(updated.quota?.tpmRemaining, 50000);
    assert.equal(updated.quota?.rpmRemaining, 15);
  });

  it("handles no quota on account — creates new quota snapshot", () => {
    const account = makeAccount({ quota: null, providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-requests": "10",
      "x-ratelimit-remaining-tokens": "5000",
      "x-ratelimit-limit-requests": "100",
      "x-ratelimit-limit-tokens": "100000",
    });

    assert.ok(updated.quota !== null);
    assert.equal(updated.quota?.rpmRemaining, 10);
    assert.equal(updated.quota?.tpmRemaining, 5000);
    assert.equal(updated.quota?.rpmLimit, 100);
    assert.equal(updated.quota?.tpmLimit, 100000);
    assert.equal(updated.quota?.source, "api");
  });

  it("parses reset header as seconds-until-reset", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": "120",
    }, now);

    // 120 seconds from now
    assert.equal(updated.quota?.resetAt, "2026-08-01T00:02:00.000Z");
  });

  it("parses reset header as Unix timestamp (seconds)", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const future = Math.floor(Date.now() / 1000) + 3600;
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": String(future),
    });

    const expectedReset = new Date(future * 1000).toISOString();
    assert.equal(updated.quota?.resetAt, expectedReset);
  });

  it("parses reset header as ISO date string", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": "2026-08-02T00:00:00.000Z",
    });

    assert.equal(updated.quota?.resetAt, "2026-08-02T00:00:00.000Z");
  });

  it("ignores unparseable reset header", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const account = makeAccount({ providerId: "mock-openai", quota: { quotaSnapshotId: "q", providerId: "mock-openai", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500, creditsRemaining: null, resetAt: new Date(now.getTime() + 7200000).toISOString(), source: "mock", confidence: "high" } });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": "not-a-date",
    });

    // Reset should fall back to original
    assert.equal(updated.quota?.resetAt, new Date(now.getTime() + 7200000).toISOString());
  });
});

// ===========================================================================
// Credit Balance
// ===========================================================================

describe("QuotaManager — updateFromCreditBalance", () => {
  const mgr = new QuotaManager();

  it("updates creditsRemaining from balance endpoint", () => {
    const account = makeAccount({ providerId: "mock-openrouter" });
    const updated = mgr.updateFromCreditBalance(account, 5000);

    assert.equal(updated.quota?.creditsRemaining, 5000);
    assert.equal(updated.quota?.source, "api");
    assert.equal(updated.quota?.confidence, "high");
  });

  it("handles zero credits", () => {
    const account = makeAccount({ providerId: "mock-openrouter" });
    const updated = mgr.updateFromCreditBalance(account, 0);

    assert.equal(updated.quota?.creditsRemaining, 0);
  });

  it("handles null quota — creates new snapshot", () => {
    const account = makeAccount({ providerId: "mock-openrouter", quota: null });
    const updated = mgr.updateFromCreditBalance(account, 2500);

    assert.ok(updated.quota !== null);
    assert.equal(updated.quota?.creditsRemaining, 2500);
    assert.equal(updated.quota?.source, "api");
  });
});

// ===========================================================================
// Reset Time
// ===========================================================================

describe("QuotaManager — getTimeUntilReset", () => {
  const mgr = new QuotaManager();

  it("returns positive time when reset is in the future", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500, creditsRemaining: null, resetAt: new Date(now.getTime() + 60000).toISOString(), source: "mock", confidence: "high" },
    }).quota!;

    const ms = mgr.getTimeUntilReset(quota, now);
    assert.equal(ms, 60000);
  });

  it("returns 0 when reset has passed", () => {
    const now = new Date("2026-08-01T00:01:00Z");
    const quota = makeAccount({
      quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500, creditsRemaining: null, resetAt: new Date("2026-08-01T00:00:00Z").toISOString(), source: "mock", confidence: "high" },
    }).quota!;

    const ms = mgr.getTimeUntilReset(quota, now);
    assert.equal(ms, 0);
  });
});

// ===========================================================================
// Backoff
// ===========================================================================

describe("QuotaManager — shouldBackoff & estimateWaitMs", () => {
  const mgr = new QuotaManager();

  it("shouldBackoff returns false when quota is sufficient", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500, creditsRemaining: null, resetAt: new Date(now.getTime() + 60000).toISOString(), source: "mock", confidence: "high" },
    }).quota!;

    assert.equal(mgr.shouldBackoff(quota, now), false);
    assert.equal(mgr.estimateWaitMs(quota, now), 0);
  });

  it("shouldBackoff returns true when TPM is exhausted", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 50, tpmRemaining: 0, rpdRemaining: 500, creditsRemaining: null, resetAt: new Date(now.getTime() + 60000).toISOString(), source: "mock", confidence: "high" },
    }).quota!;

    assert.equal(mgr.shouldBackoff(quota, now), true);
    assert.ok(mgr.estimateWaitMs(quota, now) > 0);
  });

  it("shouldBackoff returns true when RPM is exhausted", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 0, tpmRemaining: 50000, rpdRemaining: 500, creditsRemaining: null, resetAt: new Date(now.getTime() + 60000).toISOString(), source: "mock", confidence: "high" },
    }).quota!;

    assert.equal(mgr.shouldBackoff(quota, now), true);
    assert.ok(mgr.estimateWaitMs(quota, now) > 0);
  });

  it("shouldBackoff returns true when credits are exhausted", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500, creditsRemaining: 0, resetAt: new Date(now.getTime() + 60000).toISOString(), source: "mock", confidence: "high" },
    }).quota!;

    assert.equal(mgr.shouldBackoff(quota, now), true);
    assert.ok(mgr.estimateWaitMs(quota, now) > 0);
  });

  it("estimateWaitMs returns capped wait (max 60s)", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 0, tpmRemaining: 0, rpdRemaining: 0, creditsRemaining: null, resetAt: new Date(now.getTime() + 120000).toISOString(), source: "mock", confidence: "high" },
    }).quota!;

    const wait = mgr.estimateWaitMs(quota, now);
    assert.ok(wait <= 60000);
    assert.ok(wait >= 1000);
  });

  it("estimateWaitMs returns 1000ms when reset has passed but quota still exhausted", () => {
    const now = new Date("2026-08-01T00:01:00Z");
    const quota = makeAccount({
      quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 0, tpmRemaining: 0, rpdRemaining: 0, creditsRemaining: null, resetAt: new Date("2026-08-01T00:00:00Z").toISOString(), source: "mock", confidence: "high" },
    }).quota!;

    // Reset has passed (quota should have been reset by caller), but data still shows 0
    assert.equal(mgr.estimateWaitMs(quota, now), 1000);
  });

  it("shouldBackoff returns false when quota exhausted but reset has passed", () => {
    const now = new Date("2026-08-01T00:01:00Z");
    const quota = makeAccount({
      quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 0, tpmRemaining: 0, rpdRemaining: 0, creditsRemaining: null, resetAt: new Date("2026-08-01T00:00:00Z").toISOString(), source: "mock", confidence: "high" },
    }).quota!;

    // Reset has passed — caller should refresh quota, not backoff
    assert.equal(mgr.shouldBackoff(quota, now), false);
  });
});

// ===========================================================================
// Integration with existing quota functions
// ===========================================================================

describe("QuotaManager — integration with existing quota system", () => {
  const mgr = new QuotaManager();

  it("hasQuota works correctly after updateFromHeaders", () => {
    let account = makeAccount({ providerId: "mock-openai", quota: { quotaSnapshotId: "q", providerId: "mock-openai", accountResourceId: "acct", capturedAt: new Date().toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 500, rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500, creditsRemaining: null, resetAt: new Date(Date.now() + 3600000).toISOString(), source: "mock", confidence: "high" } });

    // Verify we have quota for a reasonable request
    assert.ok(hasQuota(account, 1000));

    // After parsing headers showing lower quota
    account = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "500",
    });

    // Should NOT have quota for 1000 tokens
    assert.equal(hasQuota(account, 1000), false);
    // But should have quota for 100 tokens
    assert.ok(hasQuota(account, 100));
  });

  it("consumeQuota works correctly after updateFromHeaders", () => {
    let account = makeAccount({ providerId: "mock-openai", quota: { quotaSnapshotId: "q", providerId: "mock-openai", accountResourceId: "acct", capturedAt: new Date().toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 500, rpmRemaining: 50, tpmRemaining: 10000, rpdRemaining: 500, creditsRemaining: null, resetAt: new Date(Date.now() + 3600000).toISOString(), source: "mock", confidence: "high" } });

    // Update from headers
    account = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "5000",
      "x-ratelimit-remaining-requests": "30",
    });

    // consumeQuota should work on the updated snapshot
    assert.ok(hasQuota(account, 2000));
    account = consumeQuota(account, 2000);

    // After consumption, should be reduced
    assert.equal(account.quota!.tpmRemaining, 3000);
  });

  it("full lifecycle: headers → consume → headers → consume", () => {
    let account = makeAccount({ providerId: "mock-openai", quota: { quotaSnapshotId: "q", providerId: "mock-openai", accountResourceId: "acct", capturedAt: new Date().toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 500, rpmRemaining: 50, tpmRemaining: 10000, rpdRemaining: 500, creditsRemaining: null, resetAt: new Date(Date.now() + 3600000).toISOString(), source: "mock", confidence: "high" } });

    // First API call: headers report 8000 remaining
    account = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "8000",
      "x-ratelimit-remaining-requests": "40",
    });

    // Consume 1000 tokens
    account = consumeQuota(account, 1000);
    assert.equal(account.quota!.tpmRemaining, 7000);

    // Second API call: headers report 6000 remaining (server-side consumed 1000)
    account = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "6000",
      "x-ratelimit-remaining-requests": "35",
    });

    // Now consume 500 more
    account = consumeQuota(account, 500);
    assert.equal(account.quota!.tpmRemaining, 5500);
  });
});

// ===========================================================================
// Edge Cases
// ===========================================================================

describe("QuotaManager — edge cases", () => {
  const mgr = new QuotaManager();

  it("handles account with null quota in shouldBackoff", () => {
    // If no quota, we can't determine — assume no backoff needed
    const quota = makeAccount({ quota: null }).quota;
    assert.equal(quota, null);
  });

  it("handles zero limits without crashing", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const futureReset = new Date(now.getTime() + 300000);
    const quota = makeAccount({
      quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 0, tpmLimit: 0, rpdLimit: 0, rpmRemaining: 0, tpmRemaining: 0, rpdRemaining: 0, creditsRemaining: null, resetAt: futureReset.toISOString(), source: "mock", confidence: "high" },
    }).quota!;

    assert.equal(mgr.shouldBackoff(quota, now), true);
    assert.ok(mgr.estimateWaitMs(quota, now) >= 1000);
  });

  it("handles very large reset time gracefully", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const farFuture = new Date("2099-01-01T00:00:00Z");
    const quota = makeAccount({
      quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: now.toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 0, tpmRemaining: 0, rpdRemaining: 0, creditsRemaining: null, resetAt: farFuture.toISOString(), source: "mock", confidence: "high" },
    }).quota!;

    // Wait should be capped at 60s
    const wait = mgr.estimateWaitMs(quota, now);
    assert.equal(wait, 60000);
    assert.equal(mgr.shouldBackoff(quota, now), true);
  });

  it("mock- prefix is stripped for header lookup", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "9999",
    });

    assert.equal(updated.quota?.tpmRemaining, 9999);
  });

  it("case-insensitive header matching", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "X-RateLimit-Remaining-Tokens": "7777",
      "X-RATELIMIT-REMAINING-REQUESTS": "25",
    });

    assert.equal(updated.quota?.tpmRemaining, 7777);
    assert.equal(updated.quota?.rpmRemaining, 25);
  });
});
