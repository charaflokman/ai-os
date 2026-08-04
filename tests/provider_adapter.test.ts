import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MockProvider } from "../src/providers/mockProvider.ts";
import {
  defaultCapabilities,
} from "../src/providers/types.ts";
import type {
  CapabilityMap,
  CompletionRequest,
  ProviderAdapter,
  ProviderErrorClass,
  ProviderExecutionResult,
  ProviderHealth,
  Quota,
  Usage,
} from "../src/providers/types.ts";
import { createMockProviders } from "../src/providers/mockCatalog.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeProvider(overrides?: {
  providerId?: string;
  tpmRemaining?: number;
  available?: boolean;
}): MockProvider {
  const providerId = overrides?.providerId ?? "test-provider";
  const tpmRemaining = overrides?.tpmRemaining ?? 5000;
  const available = overrides?.available ?? true;

  return new MockProvider(providerId, "openai", {
    accountResourceId: "acct_test",
    providerId,
    accountIdentifier: "test-acct",
    authenticationMethod: "mock",
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: ["test-model"],
    quota: {
      quotaSnapshotId: "quota_test",
      providerId,
      accountResourceId: "acct_test",
      capturedAt: new Date().toISOString(),
      rpmLimit: 20,
      tpmLimit: 10000,
      rpdLimit: 200,
      rpmRemaining: 20,
      tpmRemaining,
      rpdRemaining: 200,
      creditsRemaining: null,
      resetAt: new Date(Date.now() + 3600_000).toISOString(),
      source: "mock",
      confidence: "high",
    },
    lastPolicyVerification: "2026-07-30",
  }, [
    {
      modelId: "test-model",
      providerId,
      providerKind: "openai",
      displayName: "Test Model",
      taskTypes: ["coding", "research"],
      contextWindowTokens: 32000,
      supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true },
      inputCostPerMillion: 0.5,
      outputCostPerMillion: 2.0,
      latencyMs: 300,
      qualityScore: 0.88,
      reliabilityScore: 0.95,
      policyStatus: "ALLOWED",
      available,
    },
  ]);
}

function basicRequest(): CompletionRequest {
  return {
    taskId: "task_test",
    nodeId: "node_test",
    modelId: "test-model",
    inputTokens: 100,
    outputTokens: 50,
  };
}

// ===========================================================================
// 1. ProviderAdapter Compliance
// ===========================================================================

describe("Phase 2.2 — ProviderAdapter Compliance", () => {
  it("MockProvider implements all ProviderAdapter methods and returns valid results", () => {
    const provider = makeProvider();
    const adapter: ProviderAdapter = provider;
    // Verify each method exists and produces a valid result
    assert.equal(typeof adapter.providerId, "string");
    assert.ok(adapter.providerId.length > 0);
    assert.equal(typeof adapter.providerKind, "string");
    assert.ok(adapter.providerKind.length > 0);

    const models = adapter.listModels();
    assert.ok(Array.isArray(models));
    assert.ok(models.length > 0);

    const account = adapter.getAccount();
    assert.equal(typeof account.accountResourceId, "string");

    const caps = adapter.getCapabilities();
    assert.equal(typeof caps.coding, "boolean");

    const tokens = adapter.estimateTokens("test");
    assert.ok(Number.isFinite(tokens));
    assert.ok(tokens >= 1);

    const quota = adapter.getQuota();
    assert.ok(["ESTIMATED", "OBSERVED", "PROVIDER_REPORTED", "UNKNOWN"].includes(quota.source));

    const health = adapter.healthCheck();
    assert.ok(["AVAILABLE", "DEGRADED", "UNAVAILABLE", "UNKNOWN"].includes(health.status));

    const result = adapter.execute(basicRequest());
    assert.equal(typeof result.success, "boolean");
    assert.equal(typeof result.content, "string");

    const completeResult = adapter.complete({
      taskId: "t", nodeId: "n", modelId: "test-model",
      inputTokens: 10, outputTokens: 5,
    });
    assert.equal(typeof completeResult.text, "string");

    const errorClass = adapter.classifyError(new Error("test error"));
    assert.equal(errorClass, "UNKNOWN_ERROR");
  });

  it("providerId and providerKind are readonly and correct", () => {
    const provider = makeProvider({ providerId: "my-prov" });
    assert.equal(provider.providerId, "my-prov");
    assert.equal(provider.providerKind, "openai");
  });
});

// ===========================================================================
// 2. Capability System
// ===========================================================================

describe("Phase 2.2 — Capability System", () => {
  it("defaultCapabilities returns all false", () => {
    const caps = defaultCapabilities();
    for (const [key, value] of Object.entries(caps)) {
      assert.equal(value, false, `${key} should default to false`);
    }
    assert.equal(Object.keys(caps).length, 12, "Should have 12 capability flags");
  });

  it("getCapabilities derives from model supports and metrics", () => {
    const provider = makeProvider();
    const caps = provider.getCapabilities("test-model");
    assert.equal(caps.coding, true, "Model supports.code = true => coding = true");
    assert.equal(caps.tool_calling, true, "Model supports.tools = true => tool_calling = true");
    assert.equal(caps.structured_output, true);
    assert.equal(caps.vision, false, "Model supports.vision = false");
    assert.equal(caps.long_context, true, "32k context >= 30k threshold");
    assert.equal(caps.fast_response, false, "300ms >= 200ms threshold");
    assert.equal(caps.high_quality, true, "quality 0.88 >= 0.85 threshold");
    assert.equal(caps.research, true, "taskTypes includes 'research'");
    assert.equal(caps.image_generation, false, "Mock never generates images");
    assert.equal(caps.web_search, false, "Mock never searches web");
  });

  it("getCapabilities returns defaults for unknown model", () => {
    const provider = makeProvider();
    const caps = provider.getCapabilities("nonexistent-model");
    assert.deepEqual(caps, defaultCapabilities());
  });

  it("getCapabilities with no modelId uses first model", () => {
    const provider = makeProvider();
    const caps = provider.getCapabilities();
    assert.equal(caps.coding, true);
  });

  it("getCapabilities respects explicit overrides", () => {
    const overrides = new Map<string, CapabilityMap>();
    const custom = defaultCapabilities();
    custom.image_generation = true;
    custom.web_search = true;
    overrides.set("test-model", custom);

    const provider = new MockProvider("test", "openai", {
      accountResourceId: "acct_test",
      providerId: "test",
      accountIdentifier: "test",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: ["test-model"],
      quota: null,
      lastPolicyVerification: null,
    }, [{
      modelId: "test-model",
      providerId: "test",
      providerKind: "openai",
      displayName: "Test",
      taskTypes: [],
      contextWindowTokens: 4096,
      supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false },
      inputCostPerMillion: 0,
      outputCostPerMillion: 0,
      latencyMs: 100,
      qualityScore: 0.5,
      reliabilityScore: 0.5,
      policyStatus: "ALLOWED",
      available: true,
    }], overrides);

    const caps = provider.getCapabilities("test-model");
    assert.equal(caps.image_generation, true);
    assert.equal(caps.web_search, true);
  });
});

// ===========================================================================
// 3. Error Classification
// ===========================================================================

describe("Phase 2.2 — Error Classification", () => {
  it("classifies all known error types correctly", () => {
    const provider = makeProvider();

    const cases: Array<[string, ProviderErrorClass]> = [
      ["provider_unavailable:foo", "PROVIDER_ERROR"],
      ["provider_timeout:foo", "TIMEOUT"],
      ["provider_malformed_response:foo", "MALFORMED_RESPONSE"],
      ["model_unavailable:bar", "MODEL_UNAVAILABLE"],
      ["quota_exhausted:acct", "QUOTA_EXHAUSTED"],
      ["rate_limit exceeded", "RATE_LIMIT"],
      ["HTTP 429 Too Many Requests", "RATE_LIMIT"],
      ["auth failed", "AUTH_ERROR"],
      ["HTTP 401 Unauthorized", "AUTH_ERROR"],
      ["HTTP 403 Forbidden", "AUTH_ERROR"],
      ["network error", "NETWORK_ERROR"],
      ["ECONNREFUSED", "NETWORK_ERROR"],
      ["context_too_large", "CONTEXT_TOO_LARGE"],
      ["exceeds token limit", "CONTEXT_TOO_LARGE"],
      ["invalid_request format", "INVALID_REQUEST"],
      ["HTTP 400 Bad Request", "INVALID_REQUEST"],
      ["policy_block: PROHIBITED", "POLICY_BLOCK"],
      ["something completely unknown", "UNKNOWN_ERROR"],
    ];

    for (const [message, expected] of cases) {
      const result = provider.classifyError(new Error(message));
      assert.equal(result, expected, `Error "${message}" should classify as ${expected}, got ${result}`);
    }
  });

  it("classifies non-Error objects", () => {
    const provider = makeProvider();
    assert.equal(provider.classifyError("provider_timeout:x"), "TIMEOUT");
    assert.equal(provider.classifyError(42), "UNKNOWN_ERROR");
    assert.equal(provider.classifyError(null), "UNKNOWN_ERROR");
  });
});

// ===========================================================================
// 4. Quota Source & Representation
// ===========================================================================

describe("Phase 2.2 — Quota Source", () => {
  it("getQuota returns ESTIMATED source for mock quotas", () => {
    const provider = makeProvider();
    const quota = provider.getQuota();
    assert.equal(quota.source, "ESTIMATED");
    assert.equal(quota.unit, "tokens");
    assert.equal(quota.confidence, "high");
    assert.ok(Number.isFinite(quota.remaining), "remaining should be a finite number");
    assert.ok(Number.isFinite(quota.limit), "limit should be a finite number");
    assert.equal(typeof quota.resetAt, "string");
    assert.ok(quota.resetAt.length > 0);
    assert.equal(typeof quota.observedAt, "string");
    assert.ok(quota.observedAt.length > 0);
  });

  it("getQuota returns UNKNOWN for null quota", () => {
    const provider = new MockProvider("test", "local", {
      accountResourceId: "acct_null",
      providerId: "test",
      accountIdentifier: "local",
      authenticationMethod: "local",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    }, []);
    const quota = provider.getQuota();
    assert.equal(quota.source, "UNKNOWN");
    assert.equal(quota.confidence, "unknown");
    assert.equal(quota.remaining, undefined);
    assert.equal(quota.limit, undefined);
  });

  it("Quota interface shape is correct", () => {
    const provider = makeProvider({ tpmRemaining: 7500 });
    const quota: Quota = provider.getQuota();
    assert.equal(quota.remaining, 7500);
    assert.equal(quota.limit, 10000);
  });
});

// ===========================================================================
// 5. Usage Representation
// ===========================================================================

describe("Phase 2.2 — Usage Representation", () => {
  it("execute returns correct Usage structure", () => {
    const provider = makeProvider();
    const result = provider.execute(basicRequest());
    assert.equal(result.success, true);

    const usage: Usage = result.usage;
    assert.equal(usage.inputTokens, 100);
    assert.equal(usage.outputTokens, 50);
    assert.equal(usage.totalTokens, 150);
    assert.equal(usage.source, "ESTIMATED");
    assert.equal(typeof usage.timestamp, "string");
    // Optional fields should be absent
    assert.equal(usage.cachedTokens, undefined);
    assert.equal(usage.reasoningTokens, undefined);
  });
});

// ===========================================================================
// 6. Provider Health
// ===========================================================================

describe("Phase 2.2 — Provider Health", () => {
  it("healthCheck returns AVAILABLE for healthy provider", () => {
    const provider = makeProvider();
    const health: ProviderHealth = provider.healthCheck();
    assert.equal(health.status, "AVAILABLE");
    assert.equal(typeof health.latencyMs, "number");
    assert.ok(health.latencyMs > 0);
    assert.equal(typeof health.checkedAt, "string");
    assert.equal(health.reason, undefined);
  });

  it("healthCheck returns UNAVAILABLE when provider is unavailable", () => {
    const provider = makeProvider();
    provider.unavailable = true;
    const health = provider.healthCheck();
    assert.equal(health.status, "UNAVAILABLE");
    assert.ok(health.reason!.includes("unavailable"));
  });

  it("healthCheck returns UNAVAILABLE when no models available", () => {
    const provider = makeProvider({ available: false });
    const health = provider.healthCheck();
    assert.equal(health.status, "UNAVAILABLE");
    assert.ok(health.reason!.includes("No available models"));
  });

  it("healthCheck returns DEGRADED when quota is fully exhausted", () => {
    const provider = makeProvider({ tpmRemaining: 0 });
    // Also need to exhaust rpm
    const acct = provider.getAccount();
    acct.quota!.tpmRemaining = 0;
    acct.quota!.rpmRemaining = 0;
    provider.setAccount(acct);
    const health = provider.healthCheck();
    assert.equal(health.status, "DEGRADED");
    assert.ok(health.reason!.includes("Quota exhausted"));
  });
});

// ===========================================================================
// 7. Execution Result
// ===========================================================================

describe("Phase 2.2 — Execution Result", () => {
  it("successful execution returns complete ProviderExecutionResult", () => {
    const provider = makeProvider();
    const result: ProviderExecutionResult = provider.execute(basicRequest());
    assert.equal(result.success, true);
    assert.equal(result.content, "Mock result for node_test");
    assert.equal(result.providerId, "test-provider");
    assert.equal(result.modelId, "test-model");
    assert.equal(result.finishReason, "stop");
    assert.equal(result.error, undefined);
    assert.ok(Number.isFinite(result.latencyMs), "latencyMs should be a finite number");
    assert.ok(result.latencyMs > 0, "latencyMs should be positive");
  });

  it("failed execution returns error in ProviderExecutionResult", () => {
    const provider = makeProvider();
    provider.failNext = true;
    const result = provider.execute(basicRequest());
    assert.equal(result.success, false);
    assert.equal(result.content, "");
    assert.equal(result.finishReason, "error");
    assert.ok(result.error);
    assert.equal(result.error!.code, "PROVIDER_ERROR");
    assert.ok(result.error!.message.includes("provider_unavailable"));
    assert.equal(result.usage.totalTokens, 0);
  });

  it("timeout execution returns TIMEOUT error code", () => {
    const provider = makeProvider();
    provider.timeoutNext = true;
    const result = provider.execute(basicRequest());
    assert.equal(result.success, false);
    assert.equal(result.error!.code, "TIMEOUT");
  });

  it("malformed response returns MALFORMED_RESPONSE error code", () => {
    const provider = makeProvider();
    provider.malformedNext = true;
    const result = provider.execute(basicRequest());
    assert.equal(result.success, false);
    assert.equal(result.error!.code, "MALFORMED_RESPONSE");
  });

  it("quota exhaustion returns QUOTA_EXHAUSTED via execute", () => {
    const provider = makeProvider({ tpmRemaining: 10 });
    // Request 150 tokens (100+50) but only 10 remaining
    const result = provider.execute(basicRequest());
    assert.equal(result.success, false);
    assert.equal(result.error!.code, "QUOTA_EXHAUSTED");
  });

  it("model unavailable returns MODEL_UNAVAILABLE via execute", () => {
    const provider = makeProvider();
    const req = basicRequest();
    req.modelId = "nonexistent-model";
    const result = provider.execute(req);
    assert.equal(result.success, false);
    assert.equal(result.error!.code, "MODEL_UNAVAILABLE");
  });
});

// ===========================================================================
// 8. Token Estimation
// ===========================================================================

describe("Phase 2.2 — Token Estimation", () => {
  it("estimates tokens for normal text", () => {
    const provider = makeProvider();
    const text = "Hello, this is a test string for token estimation.";
    const count = provider.estimateTokens(text);
    assert.equal(count, Math.ceil(text.length / 3.5), "Token count should match ceil(charCount/3.5)");
  });

  it("returns 0 for empty string", () => {
    const provider = makeProvider();
    assert.equal(provider.estimateTokens(""), 0);
  });

  it("returns at least 1 for any non-empty string", () => {
    const provider = makeProvider();
    const count = provider.estimateTokens("a");
    assert.ok(Number.isFinite(count));
    assert.ok(count >= 1);
  });

  it("scales proportionally with text length", () => {
    const provider = makeProvider();
    const short = provider.estimateTokens("Hello");
    const long = provider.estimateTokens("Hello ".repeat(100));
    assert.ok(long > short, "Longer text should produce more tokens");
    assert.equal(long, Math.ceil(600 / 3.5), "Long token count should match ceil(600/3.5)");
  });
});

// ===========================================================================
// 9. Backward Compatibility — MockProvider & Phase 1 code
// ===========================================================================

describe("Phase 2.2 — Backward Compatibility", () => {
  it("complete() still works exactly as in Phase 1", () => {
    const provider = makeProvider();
    const result = provider.complete({
      taskId: "task_1",
      nodeId: "node_1",
      modelId: "test-model",
      inputTokens: 200,
      outputTokens: 100,
    });
    assert.equal(result.providerId, "test-provider");
    assert.equal(result.modelId, "test-model");
    assert.equal(result.text, "Mock result for node_1");
    assert.equal(result.inputTokens, 200);
    assert.equal(result.outputTokens, 100);
    assert.equal(result.latencyMs, 300);
  });

  it("complete() throws on failure — same Phase 1 behavior", () => {
    const provider = makeProvider();
    provider.failNext = true;
    assert.throws(() => provider.complete({
      taskId: "task_1",
      nodeId: "node_1",
      modelId: "test-model",
      inputTokens: 100,
      outputTokens: 50,
    }), /provider_unavailable/);
  });

  it("listModels and getAccount return defensive copies", () => {
    const provider = makeProvider();
    const models1 = provider.listModels();
    const models2 = provider.listModels();
    assert.notEqual(models1, models2);
    assert.deepEqual(models1, models2);

    const acct1 = provider.getAccount();
    const acct2 = provider.getAccount();
    assert.notEqual(acct1, acct2);
    assert.deepEqual(acct1, acct2);
  });

  it("createMockProviders all implement ProviderAdapter fully", () => {
    const providers = createMockProviders();
    assert.ok(providers.length >= 6, "Should have at least 6 mock providers");
    for (const p of providers) {
      const adapter: ProviderAdapter = p;
      // Verify methods produce valid results
      const models = adapter.listModels();
      assert.ok(Array.isArray(models));

      const account = adapter.getAccount();
      assert.equal(account.providerId, adapter.providerId);

      const caps = adapter.getCapabilities();
      for (const val of Object.values(caps)) {
        assert.equal(typeof val, "boolean");
      }

      const tokens = adapter.estimateTokens("test input");
      assert.ok(Number.isFinite(tokens));
      assert.ok(tokens > 0);

      const quota = adapter.getQuota();
      assert.ok(["ESTIMATED", "OBSERVED", "PROVIDER_REPORTED", "UNKNOWN"].includes(quota.source));
      if (quota.source !== "UNKNOWN") {
        assert.ok(Number.isFinite(quota.remaining));
      } else {
        assert.equal(quota.remaining, undefined);
      }

      const health = adapter.healthCheck();
      assert.ok(["AVAILABLE", "DEGRADED", "UNAVAILABLE", "UNKNOWN"].includes(health.status));
      assert.ok(Number.isFinite(health.latencyMs));

      const errorClass = adapter.classifyError(new Error("test error"));
      assert.equal(errorClass, "UNKNOWN_ERROR");
    }
  });
});

// ===========================================================================
// 10. Import Path Compatibility
// ===========================================================================

describe("Phase 2.2 — Import Path Compatibility", () => {
  it("ProviderAdapter and MockCompletionRequest can be imported from mockProvider.ts", async () => {
    // This test verifies that existing import paths still work
    const mod = await import("../src/providers/mockProvider.ts");
    assert.ok(mod.MockProvider);
    // The re-exports should be available
    const provider = new mod.MockProvider("test", "openai", {
      accountResourceId: "acct_test",
      providerId: "test",
      accountIdentifier: "test",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    }, []);
    assert.equal(provider.providerId, "test");
  });

  it("types can be imported from providers/types.ts", async () => {
    const mod = await import("../src/providers/types.ts");
    assert.equal(typeof mod.defaultCapabilities, "function");
    const caps = mod.defaultCapabilities();
    assert.equal(typeof caps.reasoning, "boolean");
  });
});

// ===========================================================================
// 11. Full Integration — Execute then Verify Quota Impact
// ===========================================================================

describe("Phase 2.2 — Integration: execute() + quota impact", () => {
  it("successful execute() consumes quota same as complete()", () => {
    const provider = makeProvider({ tpmRemaining: 500 });
    const quotaBefore = provider.getQuota();
    assert.equal(quotaBefore.remaining, 500);

    const result = provider.execute({
      taskId: "task_int",
      nodeId: "node_int",
      modelId: "test-model",
      inputTokens: 50,
      outputTokens: 30,
    });
    assert.equal(result.success, true);
    assert.equal(result.usage.totalTokens, 80);

    const quotaAfter = provider.getQuota();
    assert.equal(quotaAfter.remaining, 500 - 80);
  });

  it("failed execute() does not consume quota", () => {
    const provider = makeProvider({ tpmRemaining: 500 });
    provider.failNext = true;
    const result = provider.execute(basicRequest());
    assert.equal(result.success, false);
    const quotaAfter = provider.getQuota();
    assert.equal(quotaAfter.remaining, 500);
  });
});
