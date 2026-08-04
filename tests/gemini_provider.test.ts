import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { GeminiProvider } from "../src/providers/gemini/geminiProvider.ts";
import { getGeminiModelConfigs } from "../src/providers/gemini/geminiModels.ts";
import type { ProviderAdapter, ProviderErrorClass, ProviderExecutionResult } from "../src/providers/types.ts";

const TEST_MODEL_IDS = ["gemini-2.5-flash", "gemini-2.5-pro"];

function makeProvider(overrides?: { apiKey?: string | null; providerId?: string }): GeminiProvider {
  const apiKey = overrides?.apiKey ?? null;
  const providerId = overrides?.providerId ?? "gemini";
  return new GeminiProvider(providerId, apiKey, {
    accountResourceId: `acct_${providerId}`,
    providerId,
    accountIdentifier: "gemini-test",
    authenticationMethod: "api_key",
    policyStatus: "UNKNOWN",
    enabled: true,
    availableModels: TEST_MODEL_IDS,
    quota: null,
    lastPolicyVerification: null,
  }, TEST_MODEL_IDS);
}

// ===========================================================================
// 1. ProviderAdapter Compliance
// ===========================================================================
describe("Phase 2.3 — Gemini ProviderAdapter Compliance", () => {
  it("implements all ProviderAdapter methods", () => {
    const provider = makeProvider();
    const adapter: ProviderAdapter = provider;
    assert.equal(typeof adapter.providerId, "string");
    assert.equal(typeof adapter.listModels, "function");
    assert.equal(typeof adapter.getAccount, "function");
    assert.equal(typeof adapter.getCapabilities, "function");
    assert.equal(typeof adapter.estimateTokens, "function");
    assert.equal(typeof adapter.getQuota, "function");
    assert.equal(typeof adapter.healthCheck, "function");
    assert.equal(typeof adapter.execute, "function");
    assert.equal(typeof adapter.complete, "function");
    assert.equal(typeof adapter.classifyError, "function");
  });

  it("providerId and providerKind are correct", () => {
    const provider = makeProvider({ providerId: "my-gemini" });
    assert.equal(provider.providerId, "my-gemini");
    assert.equal(provider.providerKind, "google_gemini");
  });

  it("listModels returns configured models", () => {
    const provider = makeProvider();
    const models = provider.listModels();
    assert.ok(models.length >= 2);
    assert.ok(models.some((m) => m.modelId === "gemini-2.5-flash"));
    assert.ok(models.some((m) => m.modelId === "gemini-2.5-pro"));
    assert.equal(models[0].providerKind, "google_gemini");
  });

  it("getAccount returns account with correct providerId", () => {
    const provider = makeProvider();
    const acct = provider.getAccount();
    assert.equal(acct.providerId, "gemini");
    assert.equal(acct.authenticationMethod, "api_key");
  });
});

// ===========================================================================
// 2. Capability System
// ===========================================================================
describe("Phase 2.3 — Gemini Capabilities", () => {
  it("returns capabilities for known model", () => {
    const provider = makeProvider();
    const caps = provider.getCapabilities("gemini-2.5-flash");
    assert.equal(caps.coding, true);
    assert.equal(caps.tool_calling, true);
    assert.equal(caps.structured_output, true);
    assert.equal(caps.vision, true);
    assert.equal(caps.long_context, true);
    assert.equal(caps.research, true);
  });

  it("returns defaults for unknown model", () => {
    const provider = makeProvider();
    const caps = provider.getCapabilities("nonexistent-model");
    for (const val of Object.values(caps)) {
      assert.equal(val, false);
    }
  });

  it("returns capabilities for first model when no modelId given", () => {
    const provider = makeProvider();
    const caps = provider.getCapabilities();
    assert.equal(typeof caps.coding, "boolean");
  });

  it("each capability is boolean", () => {
    const provider = makeProvider();
    const caps = provider.getCapabilities("gemini-2.5-pro");
    for (const [key, val] of Object.entries(caps)) {
      assert.equal(typeof val, "boolean", `${key} should be boolean`);
    }
  });
});

// ===========================================================================
// 3. Error Classification
// ===========================================================================
describe("Phase 2.3 — Gemini Error Classification", () => {
  it("classifies all known error types correctly", () => {
    const provider = makeProvider();
    const cases: Array<[string, ProviderErrorClass]> = [
      ["API_KEY_INVALID", "AUTH_ERROR"],
      ["API key not found", "AUTH_ERROR"],
      ["AUTH_ERROR:gemini", "AUTH_ERROR"],
      ["RATE_LIMIT exceeded", "RATE_LIMIT"],
      ["HTTP 429 Too Many Requests", "RATE_LIMIT"],
      ["QUOTA_EXHAUSTED", "QUOTA_EXHAUSTED"],
      ["insufficient_quota", "QUOTA_EXHAUSTED"],
      ["timeout: request took too long", "TIMEOUT"],
      ["DeadlineExceeded", "TIMEOUT"],
      ["network error", "NETWORK_ERROR"],
      ["ECONNREFUSED", "NETWORK_ERROR"],
      ["ENOTFOUND", "NETWORK_ERROR"],
      ["INVALID_ARGUMENT: bad request", "INVALID_REQUEST"],
      ["HTTP 400 Bad Request", "INVALID_REQUEST"],
      ["model_unavailable:gemini-xyz", "MODEL_UNAVAILABLE"],
      ["NOT_FOUND: model not found", "MODEL_UNAVAILABLE"],
      ["HTTP 404", "MODEL_UNAVAILABLE"],
      ["context_too_large", "CONTEXT_TOO_LARGE"],
      ["exceeds token limit", "CONTEXT_TOO_LARGE"],
      ["malformed_response", "MALFORMED_RESPONSE"],
      ["SAFETY: blocked content", "POLICY_BLOCK"],
      ["blocked due to safety", "POLICY_BLOCK"],
      ["InternalServerError", "PROVIDER_ERROR"],
      ["HTTP 500", "PROVIDER_ERROR"],
      ["HTTP 503", "PROVIDER_ERROR"],
      ["something completely unknown", "UNKNOWN_ERROR"],
    ];
    for (const [message, expected] of cases) {
      const result = provider.classifyError(new Error(message));
      assert.equal(result, expected, `Error "${message}" should classify as ${expected}, got ${result}`);
    }
  });

  it("classifies non-Error objects", () => {
    const provider = makeProvider();
    assert.equal(provider.classifyError("AUTH_ERROR:x"), "AUTH_ERROR");
    assert.equal(provider.classifyError(42), "UNKNOWN_ERROR");
    assert.equal(provider.classifyError(null), "UNKNOWN_ERROR");
  });

  it("classifies errors with numeric status", () => {
    const provider = makeProvider();
    assert.equal(provider.classifyError({ status: 401, message: "unauthorized" }), "AUTH_ERROR");
    assert.equal(provider.classifyError({ status: 429, message: "rate limited" }), "RATE_LIMIT");
    assert.equal(provider.classifyError({ status: 404, message: "not found" }), "MODEL_UNAVAILABLE");
    assert.equal(provider.classifyError({ status: 500, message: "server error" }), "PROVIDER_ERROR");
  });
});

// ===========================================================================
// 4. Quota
// ===========================================================================
describe("Phase 2.3 — Gemini Quota", () => {
  it("returns UNKNOWN quota when no API key", () => {
    const provider = makeProvider();
    const q = provider.getQuota();
    assert.equal(q.source, "UNKNOWN");
    assert.equal(q.confidence, "unknown");
    assert.equal(q.remaining, undefined);
  });

  it("returns UNKNOWN quota even with API key (no provider-reported quota)", () => {
    const provider = makeProvider({ apiKey: "test-key" });
    const q = provider.getQuota();
    assert.equal(q.source, "UNKNOWN");
    assert.equal(q.unit, "tokens");
  });
});

// ===========================================================================
// 5. Token Estimation
// ===========================================================================
describe("Phase 2.3 — Gemini Token Estimation", () => {
  it("estimates tokens for normal text using heuristic", () => {
    const provider = makeProvider();
    const text = "Hello, this is a test string for token estimation.";
    const count = provider.estimateTokens(text);
    assert.equal(count, Math.ceil(text.length / 3.5));
  });

  it("returns 0 for empty string", () => {
    const provider = makeProvider();
    assert.equal(provider.estimateTokens(""), 0);
  });
});

// ===========================================================================
// 6. Health Check
// ===========================================================================
describe("Phase 2.3 — Gemini Health Check", () => {
  it("returns UNAVAILABLE when no API key", () => {
    const provider = makeProvider();
    const health = provider.healthCheck();
    assert.equal(health.status, "UNAVAILABLE");
    assert.ok(typeof health.checkedAt === "string");
  });

  it("returns AVAILABLE when API key present (no real request)", () => {
    const provider = makeProvider({ apiKey: "test-key-12345" });
    const health = provider.healthCheck(false);
    assert.equal(health.status, "AVAILABLE");
    assert.equal(health.latencyMs, 0);
  });

  it("uses cached health state", () => {
    const provider = makeProvider({ apiKey: "test-key-12345" });
    const first = provider.healthCheck(false);
    const second = provider.healthCheck(false);
    assert.equal(first.status, second.status);
  });
});

// ===========================================================================
// 7. Execution (with no API key — sync error path)
// ===========================================================================
describe("Phase 2.3 — Gemini Execution (no API key)", () => {
  it("execute returns AUTH_ERROR when no API key", async () => {
    const provider = makeProvider();
    const result = await provider.execute({
      taskId: "t1",
      nodeId: "n1",
      modelId: "gemini-2.5-flash",
      inputTokens: 10,
      outputTokens: 5,
    });
    assert.equal(result.success, false);
    assert.equal(result.finishReason, "error");
    assert.ok(result.error);
    assert.equal(result.error.code, "AUTH_ERROR");
    assert.equal(result.usage.totalTokens, 0);
  });
});

// ===========================================================================
// 8. Backward Compatibility — complete()
// ===========================================================================
describe("Phase 2.3 — Gemini Backward Compatibility", () => {
  it("complete() returns MockCompletionResult", () => {
    const provider = makeProvider();
    const result = provider.complete({
      taskId: "t1",
      nodeId: "n1",
      modelId: "gemini-2.5-flash",
      inputTokens: 100,
      outputTokens: 50,
    });
    assert.equal(result.providerId, "gemini");
    assert.equal(result.modelId, "gemini-2.5-flash");
    assert.equal(typeof result.text, "string");
    assert.ok(result.text.includes("n1"));
    assert.equal(result.inputTokens, 100);
    assert.equal(result.outputTokens, 50);
  });

  it("complete() throws for unavailable model", () => {
    const provider = makeProvider();
    assert.throws(() => provider.complete({
      taskId: "t1",
      nodeId: "n1",
      modelId: "nonexistent-model",
      inputTokens: 10,
      outputTokens: 5,
    }), /model_unavailable/);
  });

  it("can be used as ProviderAdapter type", () => {
    const provider = makeProvider();
    const adapter: ProviderAdapter = provider;
    assert.equal(typeof adapter.complete, "function");
    assert.equal(typeof adapter.execute, "function");
  });
});

// ===========================================================================
// 9. Model Configuration
// ===========================================================================
describe("Phase 2.3 — Gemini Model Configuration", () => {
  it("model configs have correct structure", () => {
    const configs = getGeminiModelConfigs();
    assert.ok(configs.length >= 3);
    for (const config of configs) {
      assert.equal(typeof config.modelId, "string");
      assert.ok(config.modelId.startsWith("gemini-"));
      assert.ok(config.contextWindowTokens > 0);
      assert.equal(typeof config.supportsTools, "boolean");
    }
  });

  it("first model is gemini-2.5-flash", () => {
    const configs = getGeminiModelConfigs();
    assert.equal(configs[0].modelId, "gemini-2.5-flash");
  });
});

// ===========================================================================
// 10. ListModels with filtered modelIds
// ===========================================================================
describe("Phase 2.3 — Gemini ListModels", () => {
  it("returns only requested models when modelIds specified", () => {
    const provider = makeProvider();
    const models = provider.listModels();
    const modelIds = models.map((m) => m.modelId);
    assert.ok(modelIds.includes("gemini-2.5-flash"));
    assert.ok(modelIds.includes("gemini-2.5-pro"));
  });

  it("returns ModelCatalogEntry with correct types", () => {
    const provider = makeProvider();
    const models = provider.listModels();
    for (const m of models) {
      assert.equal(m.providerKind, "google_gemini");
      assert.equal(typeof m.contextWindowTokens, "number");
      assert.equal(typeof m.supports.tools, "boolean");
      assert.equal(m.policyStatus, "ALLOWED");
    }
  });
});

// ===========================================================================
// 11. Factory
// ===========================================================================
describe("Phase 2.3 — Gemini Factory", () => {
  it("createGeminiProvider returns configured provider", async () => {
    const { createGeminiProvider } = await import("../src/providers/gemini/geminiFactory.ts");
    const provider = createGeminiProvider("test-gemini");
    assert.equal(provider.providerId, "test-gemini");
    assert.equal(provider.providerKind, "google_gemini");
    assert.ok(provider.listModels().length > 0);
  });

  it("factory creates provider with UNKNOWN policy", async () => {
    const { createGeminiProvider, getGeminiApiKey } = await import("../src/providers/gemini/geminiFactory.ts");
    const provider = createGeminiProvider();
    const acct = provider.getAccount();
    assert.equal(acct.policyStatus, "UNKNOWN");
  });
});
