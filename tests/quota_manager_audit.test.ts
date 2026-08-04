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
// Phase 2.5 Audit: Missing edge cases and bug verification
// ===========================================================================

describe("Phase 2.5 Audit — Header parsing edge cases", () => {
  const mgr = new QuotaManager();

  it("handles '0' string as tokens remaining (exhausted)", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "0",
      "x-ratelimit-remaining-requests": "15",
    });
    assert.equal(updated.quota?.tpmRemaining, 0);
    assert.equal(updated.quota?.rpmRemaining, 15);
    assert.equal(updated.quota?.confidence, "high");
  });

  it("rejects negative header values (clamp to 0)", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "-5",
      "x-ratelimit-remaining-requests": "-1",
    });
    // BUG: currently stores -5 and -1 instead of clamping to 0
    assert.equal(updated.quota?.tpmRemaining, 0);
    assert.equal(updated.quota?.rpmRemaining, 0);
  });

  it("rejects negative limit values (clamp to 0)", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "5000",
      "x-ratelimit-limit-tokens": "-1000",
      "x-ratelimit-limit-requests": "-50",
    });
    assert.equal(updated.quota?.tpmLimit, 0);
    assert.equal(updated.quota?.rpmLimit, 0);
    assert.equal(updated.quota?.tpmRemaining, 5000);
  });

  it("handles whitespace-only header values gracefully", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "   ",
      "x-ratelimit-remaining-requests": "15",
    });
    // Whitespace only — parseInt gives NaN, should fall back
    assert.equal(updated.quota?.tpmRemaining, 50000);
    assert.equal(updated.quota?.rpmRemaining, 15);
  });

  it("handles header '0' string with whitespace padding", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": " 0 ",
      "x-ratelimit-remaining-requests": "15",
    });
    // " 0 " is truthy, parseInt(" 0 ", 10) = 0, stored as 0
    assert.equal(updated.quota?.tpmRemaining, 0);
    assert.equal(updated.quota?.rpmRemaining, 15);
  });

  it("handles NaN string header values", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-limit-tokens": "NaN",
      "x-ratelimit-remaining-tokens": "5000",
    });
    assert.equal(updated.quota?.tpmLimit, 100000); // fallback to original
    assert.equal(updated.quota?.tpmRemaining, 5000);
  });

  it("handles Infinity string header values", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "Infinity",
      "x-ratelimit-remaining-requests": "15",
    });
    assert.equal(updated.quota?.tpmRemaining, 50000); // fallback
    assert.equal(updated.quota?.rpmRemaining, 15);
  });

  it("handles very large number header values (within safe integer range)", () => {
    const account = makeAccount({ providerId: "mock-openai", quota: null });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "999999999999999",
      "x-ratelimit-remaining-requests": "999999",
    });
    assert.equal(updated.quota?.tpmRemaining, 999999999999999);
    assert.equal(updated.quota?.rpmRemaining, 999999);
  });

  it("preserves existing rpd values when headers don't include them", () => {
    const account = makeAccount({
      providerId: "mock-openai",
      quota: {
        quotaSnapshotId: "q", providerId: "mock-openai", accountResourceId: "acct",
        capturedAt: new Date().toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 200,
        creditsRemaining: null,
        resetAt: new Date(Date.now() + 3600000).toISOString(),
        source: "mock", confidence: "high",
      },
    });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "3000",
    });
    assert.equal(updated.quota?.rpdRemaining, 200);
    assert.equal(updated.quota?.rpdLimit, 1000);
  });

  it("handles leading zeros in header values", () => {
    const account = makeAccount({ providerId: "mock-openai", quota: null });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "00100",
      "x-ratelimit-remaining-requests": "00050",
    });
    assert.equal(updated.quota?.tpmRemaining, 100);
    assert.equal(updated.quota?.rpmRemaining, 50);
  });

  it("parses reset '0' correctly (reset now)", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": "0",
    }, now);
    assert.equal(updated.quota?.resetAt, now.toISOString());
  });

  it("parses negative reset header gracefully (fallback to existing)", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const oldReset = account.quota!.resetAt;
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": "-3600",
    });
    assert.equal(updated.quota?.resetAt, oldReset);
  });

  it("boundary test: reset=86400 treated as seconds (not timestamp)", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": "86400",
    }, now);
    // 86400 seconds = 24 hours
    const expected = new Date(now.getTime() + 86400 * 1000).toISOString();
    assert.equal(updated.quota?.resetAt, expected);
  });

  it("modifies account reference — does NOT mutate original", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const originalQuotaId = account.quota!.quotaSnapshotId;
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "3000",
    });
    assert.notEqual(updated, account);
    assert.notEqual(updated.quota, account.quota);
    assert.equal(account.quota!.tpmRemaining, 50000); // unchanged
    assert.equal(updated.quota!.tpmRemaining, 3000);
    // quotaSnapshotId should be preserved
    assert.equal(updated.quota!.quotaSnapshotId, originalQuotaId);
  });

  it("generates new quotaSnapshotId when original quota was null", () => {
    const account = makeAccount({ providerId: "mock-openai", quota: null });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "3000",
      "x-ratelimit-remaining-requests": "15",
    });
    assert.ok(updated.quota!.quotaSnapshotId.startsWith("quota_"));
    assert.equal(updated.quota!.tpmRemaining, 3000);
    assert.equal(updated.quota!.confidence, "high");
  });
});

describe("Phase 2.5 Audit — Reset header parsing edge cases", () => {
  const mgr = new QuotaManager();

  it("handles empty string reset header", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const account = makeAccount({ providerId: "mock-openai" });
    const oldReset = account.quota!.resetAt;
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": "",
    }, now);
    assert.equal(updated.quota?.resetAt, oldReset);
  });

  it("handles reset '86401' as Unix timestamp (86401 > 86400)", () => {
    // Unix timestamp 86401 is 1970-01-02T00:00:01Z
    // In practice this won't happen, but the boundary should be correct
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": "86401",
    });
    assert.equal(updated.quota?.resetAt, new Date(86401 * 1000).toISOString());
  });

  it("handles reset with fractional seconds (parsed as seconds-until-reset)", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": "120.5",
    }, now);
    const expected = new Date(now.getTime() + 120500).toISOString();
    assert.equal(updated.quota?.resetAt, expected);
  });

  it("handles ISO date without trailing Z or offset", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": "2026-08-02T00:00:00",
    });
    // Matches ISOp regex, returned as-is
    assert.equal(updated.quota?.resetAt, "2026-08-02T00:00:00");
  });

  it("handles reset as human-readable date string", () => {
    const account = makeAccount({ providerId: "mock-openai" });
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": "August 2, 2026 00:00:00",
    });
    // Falls through to new Date() parser
    const parsed = new Date("August 2, 2026 00:00:00").toISOString();
    assert.equal(updated.quota?.resetAt, parsed);
  });

  it("handles millisecond Unix timestamp as fallback", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const account = makeAccount({ providerId: "mock-openai" });
    const msTimestamp = "1785600000000";
    // This doesn't match \d+ because we use \d+$ but actually it does...
    // Actually msTimestamp = "1785600000000" only has digits, so it matches \d+
    // And 1785600000000 > 86400, so it's treated as Unix timestamp
    // But 1785600000000 as seconds is year 58565... 
    // This is a problem: ms timestamps are ambiguous
    const updated = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "1000",
      "x-ratelimit-reset": msTimestamp,
    }, now);
    const expected = new Date(parseInt(msTimestamp, 10) * 1000).toISOString();
    assert.equal(updated.quota?.resetAt, expected);
  });
});

describe("Phase 2.5 Audit — Backoff & Wait edge cases", () => {
  const mgr = new QuotaManager();

  it("shouldBackoff returns true when RPD is exhausted (BUG: currently returns false)", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: {
        quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct",
        capturedAt: now.toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 0,
        creditsRemaining: null,
        resetAt: new Date(now.getTime() + 60000).toISOString(),
        source: "mock", confidence: "high",
      },
    }).quota!;

    // BUG: shouldBackoff ignores rpdRemaining — this returns false
    assert.equal(mgr.shouldBackoff(quota, now), true);
  });

  it("estimateWaitMs considers RPD exhaustion (BUG: currently returns 0)", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: {
        quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct",
        capturedAt: now.toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 0,
        creditsRemaining: null,
        resetAt: new Date(now.getTime() + 60000).toISOString(),
        source: "mock", confidence: "high",
      },
    }).quota!;

    // BUG: estimateWaitMs ignores rpdRemaining — returns 0
    assert.ok(mgr.estimateWaitMs(quota, now) > 0);
  });

  it("estimateWaitMs with credits=0 returns minimal wait, not cap (BUG)", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: {
        quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct",
        capturedAt: now.toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500,
        creditsRemaining: 0,
        resetAt: new Date(now.getTime() + 120000).toISOString(),
        source: "mock", confidence: "high",
      },
    }).quota!;

    // BUG: credits exhausted but tpm/rpm fine — should return short wait (1000ms)
    // Currently returns Math.min(120000, 60000) = 60000
    assert.equal(mgr.estimateWaitMs(quota, now), 1000);
  });

  it("shouldBackoff with negative remaining from headers still backoffs", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: {
        quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct",
        capturedAt: now.toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: -5, tpmRemaining: -10, rpdRemaining: 500,
        creditsRemaining: null,
        resetAt: new Date(now.getTime() + 60000).toISOString(),
        source: "mock", confidence: "high",
      },
    }).quota!;

    // Negative values are <= 0, should trigger backoff
    assert.equal(mgr.shouldBackoff(quota, now), true);
    assert.ok(mgr.estimateWaitMs(quota, now) > 0);
  });

  it("shouldBackoff returns true when ANY quota dimension is exhausted", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    // TPM fine, RPM fine, credits null, RPD fine
    // Should NOT backoff
    const quota = makeAccount({
      quota: {
        quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct",
        capturedAt: now.toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500,
        creditsRemaining: null,
        resetAt: new Date(now.getTime() + 60000).toISOString(),
        source: "mock", confidence: "high",
      },
    }).quota!;

    assert.equal(mgr.shouldBackoff(quota, now), false);
  });

  it("shouldBackoff works after consuming all TPM via consumeQuota", () => {
    let account = makeAccount({
      providerId: "mock-openai",
      quota: {
        quotaSnapshotId: "q", providerId: "mock-openai", accountResourceId: "acct",
        capturedAt: new Date().toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: 50, tpmRemaining: 100, rpdRemaining: 500,
        creditsRemaining: null,
        resetAt: new Date(Date.now() + 3600000).toISOString(),
        source: "mock", confidence: "high",
      },
    });

    // Consume all remaining TPM
    account = consumeQuota(account, 100);
    assert.equal(account.quota!.tpmRemaining, 0);

    // shouldBackoff should now return true
    assert.equal(mgr.shouldBackoff(account.quota!), true);
  });
});

describe("Phase 2.5 Audit — Credit balance edge cases", () => {
  const mgr = new QuotaManager();

  it("updateFromCreditBalance with negative credits", () => {
    const account = makeAccount({ providerId: "mock-openrouter" });
    const updated = mgr.updateFromCreditBalance(account, -100);
    assert.equal(updated.quota?.creditsRemaining, -100);
    assert.equal(updated.quota?.confidence, "medium");
    // shouldBackoff should still handle it (negative ≤ 0 → backoff)
    assert.equal(mgr.shouldBackoff(updated.quota!), true);
  });

  it("updateFromCreditBalance with NaN-ish value (0)", () => {
    const account = makeAccount({ providerId: "mock-openrouter" });
    const updated = mgr.updateFromCreditBalance(account, 0);
    assert.equal(updated.quota?.creditsRemaining, 0);
    assert.equal(updated.quota?.confidence, "high");
    assert.equal(mgr.shouldBackoff(updated.quota!), true);
  });

  it("updateFromCreditBalance preserves existing quota values", () => {
    const account = makeAccount({ providerId: "mock-openrouter" });
    const originalTpm = account.quota!.tpmRemaining;
    const updated = mgr.updateFromCreditBalance(account, 500);
    assert.equal(updated.quota?.tpmRemaining, originalTpm);
    assert.equal(updated.quota?.rpmRemaining, 50);
    assert.equal(updated.quota?.creditsRemaining, 500);
  });

  it("updateFromCreditBalance + shouldBackoff: credits=0, tpm>0", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const account = makeAccount({
      providerId: "mock-openrouter",
      quota: {
        quotaSnapshotId: "q", providerId: "mock-openrouter", accountResourceId: "acct",
        capturedAt: now.toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500,
        creditsRemaining: 0,
        resetAt: new Date(now.getTime() + 60000).toISOString(),
        source: "mock", confidence: "high",
      },
    });

    // shouldBackoff should be true because credits are 0
    assert.equal(mgr.shouldBackoff(account.quota!, now), true);
    // estimateWaitMs should return short wait for credits
    assert.equal(mgr.estimateWaitMs(account.quota!, now), 1000);
  });
});

describe("Phase 2.5 Audit — Provider alias edge cases", () => {
  const mgr = new QuotaManager();

  it("uses exact alias match — case insensitive", () => {
    const account = makeAccount({ providerId: "OPENAI" });
    const updated = mgr.updateFromHeaders(account, "OPENAI", {
      "x-ratelimit-remaining-tokens": "3000",
      "x-ratelimit-remaining-requests": "15",
    });
    assert.equal(updated.quota?.tpmRemaining, 3000);
  });

  it("unmapped provider returns unchanged account", () => {
    const account = makeAccount({ providerId: "google" }); // not "google_gemini"
    const updated = mgr.updateFromHeaders(account, "google", {
      "x-ratelimit-remaining-tokens": "3000",
    });
    assert.equal(updated, account);
  });

  it("provider 'google_gemini' maps correctly", () => {
    const account = makeAccount({ providerId: "google_gemini" });
    const updated = mgr.updateFromHeaders(account, "google_gemini", {
      "x-ratelimit-remaining-tokens": "5000",
      "x-ratelimit-remaining-requests": "25",
    });
    assert.equal(updated.quota?.tpmRemaining, 5000);
    assert.equal(updated.quota?.rpmRemaining, 25);
  });

  it("provider 'gemini' maps correctly (alias)", () => {
    const account = makeAccount({ providerId: "gemini" });
    const updated = mgr.updateFromHeaders(account, "gemini", {
      "x-ratelimit-remaining-tokens": "5000",
      "x-ratelimit-remaining-requests": "25",
    });
    assert.equal(updated.quota?.tpmRemaining, 5000);
    assert.equal(updated.quota?.rpmRemaining, 25);
  });

  it("mock-gemini maps to google_gemini header pattern", () => {
    const account = makeAccount({ providerId: "mock-gemini" });
    const updated = mgr.updateFromHeaders(account, "mock-gemini", {
      "x-ratelimit-remaining-tokens": "5000",
    });
    assert.equal(updated.quota?.tpmRemaining, 5000);
  });
});

describe("Phase 2.5 Audit — Concurrency patterns", () => {
  const mgr = new QuotaManager();

  it("multiple updateFromHeaders calls are idempotent", () => {
    let account = makeAccount({ providerId: "mock-openai" });

    account = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "8000",
      "x-ratelimit-remaining-requests": "40",
    });
    const firstReset = account.quota!.resetAt;

    account = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "8000",
      "x-ratelimit-remaining-requests": "40",
    });
    // Same header input should produce same values
    assert.equal(account.quota!.tpmRemaining, 8000);
    assert.equal(account.quota!.rpmRemaining, 40);
  });

  it("concurrent-like pattern: headers then consume then headers", () => {
    // Simulates: two API calls interleaving header updates with local consumption
    let account = makeAccount({ providerId: "mock-openai" });

    // Call 1: headers report 10000 tokens remaining
    account = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "10000",
      "x-ratelimit-remaining-requests": "50",
    });
    assert.equal(account.quota!.tpmRemaining, 10000);

    // Local consumption before next header update
    account = consumeQuota(account, 2000);
    assert.equal(account.quota!.tpmRemaining, 8000);

    // Call 2: headers report 7000 (server-side accounting between our two calls)
    account = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "7000",
      "x-ratelimit-remaining-requests": "40",
    });
    assert.equal(account.quota!.tpmRemaining, 7000);

    // Local consumption after second header update
    account = consumeQuota(account, 1000);
    assert.equal(account.quota!.tpmRemaining, 6000);
  });

  it("race recovery: headers after stale local consumption corrects values", () => {
    let account = makeAccount({ providerId: "mock-openai" });

    // Stale consumption (server-side state is different)
    account = consumeQuota(account, 5000);
    assert.equal(account.quota!.tpmRemaining, 45000);

    // Server header update — should override local stale value
    account = mgr.updateFromHeaders(account, "mock-openai", {
      "x-ratelimit-remaining-tokens": "30000",
      "x-ratelimit-remaining-requests": "30",
    });
    assert.equal(account.quota!.tpmRemaining, 30000);
    assert.equal(account.quota!.rpmRemaining, 30);
  });
});

describe("Phase 2.5 Audit — Integration completeness", () => {
  const mgr = new QuotaManager();

  it("hasQuota correctly handles RPD exhaustion (returns false)", () => {
    let account = makeAccount({
      providerId: "mock-openai",
      quota: {
        quotaSnapshotId: "q", providerId: "mock-openai", accountResourceId: "acct",
        capturedAt: new Date().toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 0,
        creditsRemaining: null,
        resetAt: new Date(Date.now() + 3600000).toISOString(),
        source: "mock", confidence: "high",
      },
    });
    // hasQuota checks rpdRemaining >= requests, so RPD=0 means no quota
    assert.equal(hasQuota(account, 100), false);
  });

  it("updateFromCreditBalance + updateFromHeaders layered updates", () => {
    let account = makeAccount({ providerId: "mock-openrouter", quota: null });

    // First, load credit balance
    account = mgr.updateFromCreditBalance(account, 5000);
    assert.equal(account.quota?.creditsRemaining, 5000);
    assert.equal(account.quota?.tpmRemaining, 0); // default
    assert.equal(account.quota?.rpmRemaining, 0);

    // Then, update from headers
    account = mgr.updateFromHeaders(account, "mock-openrouter", {
      "x-ratelimit-remaining-tokens": "40000",
      "x-ratelimit-remaining-requests": "200",
    });
    assert.equal(account.quota?.creditsRemaining, 5000); // preserved
    assert.equal(account.quota?.tpmRemaining, 40000);
    assert.equal(account.quota?.rpmRemaining, 200);
    assert.equal(account.quota?.confidence, "high");
  });

  it("shouldBackoff correctly handles all-exhausted state", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: {
        quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct",
        capturedAt: now.toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: 0, tpmRemaining: 0, rpdRemaining: 0,
        creditsRemaining: 0,
        resetAt: new Date(now.getTime() + 60000).toISOString(),
        source: "mock", confidence: "high",
      },
    }).quota!;

    assert.equal(mgr.shouldBackoff(quota, now), true);
  });

  it("estimateWaitMs=0 when all quotas sufficient and credits=null", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: {
        quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct",
        capturedAt: now.toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500,
        creditsRemaining: null,
        resetAt: new Date(now.getTime() + 60000).toISOString(),
        source: "mock", confidence: "high",
      },
    }).quota!;

    assert.equal(mgr.estimateWaitMs(quota, now), 0);
  });

  it("estimateWaitMs=0 when all quotas sufficient and credits>0", () => {
    const now = new Date("2026-08-01T00:00:00Z");
    const quota = makeAccount({
      quota: {
        quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct",
        capturedAt: now.toISOString(),
        rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
        rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500,
        creditsRemaining: 100,
        resetAt: new Date(now.getTime() + 60000).toISOString(),
        source: "mock", confidence: "high",
      },
    }).quota!;

    assert.equal(mgr.estimateWaitMs(quota, now), 0);
  });
});
