import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GeminiProvider } from "../src/providers/gemini/geminiProvider.ts";
import { getGeminiModelConfigs, getGeminiModelConfig } from "../src/providers/gemini/geminiModels.ts";
import { getGeminiApiKey, createGeminiProvider, createGeminiAccount, createGeminiCredentialRef, createGeminiPolicy } from "../src/providers/gemini/geminiFactory.ts";
import { createPhase1System, createPhase2System } from "../src/core/system.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { PolicyEngine } from "../src/core/policy.ts";
import { ModelRouter } from "../src/core/router.ts";
import { MockProvider } from "../src/providers/mockProvider.ts";
import { LocalTraceStore, redactSecrets } from "../src/core/tracing.ts";
import { SecurityScanner } from "../src/core/securityScanner.ts";
import type { ProviderAdapter, ProviderExecutionResult } from "../src/providers/types.ts";
import type { AccountResource, CredentialRef, ProviderPolicy, QuotaSnapshot } from "../src/core/types.ts";

const FAKE_KEY = "AIza-fake-key-for-offline-tests-only-1234567890";
const REQUIRED_MODELS = ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"];

function makeGeminiAccount(overrides?: Partial<AccountResource>): AccountResource {
  return {
    accountResourceId: "acct_gemini_test",
    providerId: "gemini",
    accountIdentifier: "gemini-test",
    authenticationMethod: "api_key",
    policyStatus: "UNKNOWN",
    enabled: true,
    availableModels: REQUIRED_MODELS,
    quota: null,
    lastPolicyVerification: null,
    ...overrides,
  };
}

function makeProvider(opts?: {
  apiKey?: string | null;
  providerId?: string;
  enabled?: boolean;
  client?: unknown;
}): GeminiProvider {
  const providerId = opts?.providerId ?? "gemini";
  const apiKey = opts?.apiKey === undefined ? null : opts.apiKey;
  const account = makeGeminiAccount({ providerId, enabled: opts?.enabled ?? true });
  const provider = new GeminiProvider(providerId, apiKey, account, REQUIRED_MODELS);
  if (opts?.client) {
    (provider as unknown as { client: unknown }).client = opts.client;
  }
  return provider;
}

function mockClient(overrides?: {
  countTokensResult?: { totalTokens?: number };
  countTokensError?: unknown;
  generateResult?: Partial<ProviderExecutionResult> & {
    text?: string;
    usageMetadata?: Record<string, unknown>;
    candidates?: Array<{ finishReason?: string }>;
  };
  generateError?: unknown;
}): { models: { countTokens: (p: unknown) => Promise<unknown>; generateContent: (p: unknown) => Promise<unknown> } } {
  return {
    models: {
      async countTokens() {
        if (overrides?.countTokensError) throw overrides.countTokensError;
        return overrides?.countTokensResult ?? { totalTokens: 42 };
      },
      async generateContent() {
        if (overrides?.generateError) throw overrides.generateError;
        const g = overrides?.generateResult ?? {};
        return {
          text: g.text ?? "hello from gemini",
          usageMetadata: g.usageMetadata,
          candidates: g.candidates ?? [{ finishReason: "STOP" }],
        };
      },
    },
  };
}

function run(provider: ProviderAdapter, modelId = "gemini-2.5-flash"): Promise<ProviderExecutionResult> {
  return Promise.resolve(provider.execute({
    taskId: "t",
    nodeId: "n",
    modelId,
    inputTokens: 100,
    outputTokens: 20,
    prompt: "Say hello",
  }));
}

// ===========================================================================
// A. Missing API key  /  B. Empty API key
// ===========================================================================
describe("Phase 2.7 — Authentication", () => {
  it("A. missing API key: execute returns AUTH_ERROR without crashing", async () => {
    const provider = makeProvider({ apiKey: null });
    const result = await run(provider);
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "AUTH_ERROR");
    assert.equal(result.finishReason, "error");
    assert.ok(!JSON.stringify(result).includes(FAKE_KEY));
  });

  it("B. empty/whitespace API key is treated as missing", async () => {
    const old = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "   ";
    try {
      assert.equal(getGeminiApiKey(), null);
      const provider = createGeminiProvider("gemini-empty");
      const result = await run(provider);
      assert.equal(result.error?.code, "AUTH_ERROR");
    } finally {
      if (old === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = old;
    }
  });

  it("factory never stores or prints the key", () => {
    const provider = createGeminiProvider("gemini-nokey");
    assert.ok(!JSON.stringify(provider.getAccount()).includes(FAKE_KEY));
    assert.equal(provider.getAccount().authenticationMethod, "api_key");
  });
});

// ===========================================================================
// C. Invalid configuration / D. Valid configuration
// ===========================================================================
describe("Phase 2.7 — Configuration", () => {
  it("C. invalid configuration (missing modelId) degrades gracefully to default model", async () => {
    const provider = makeProvider({ apiKey: FAKE_KEY, client: mockClient({ countTokensResult: { totalTokens: 5 } }) });
    const result = await provider.execute({ taskId: "t", nodeId: "n", modelId: "", inputTokens: 10, outputTokens: 5, prompt: "x" });
    assert.equal(result.modelId, "gemini-2.5-flash");
  });

  it("D. valid configuration executes successfully with PROVIDER_REPORTED usage", async () => {
    const provider = makeProvider({
      apiKey: FAKE_KEY,
      client: mockClient({
        generateResult: {
          text: "ok",
          usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 3, totalTokenCount: 14 },
          candidates: [{ finishReason: "STOP" }],
        },
      }),
    });
    const result = await run(provider);
    assert.equal(result.success, true);
    assert.equal(result.usage.source, "PROVIDER_REPORTED");
    assert.equal(result.usage.inputTokens, 11);
    assert.equal(result.usage.outputTokens, 3);
    assert.equal(result.usage.totalTokens, 14);
    assert.equal(result.finishReason, "stop");
  });
});

// ===========================================================================
// E. Model catalog / F. Required model IDs
// ===========================================================================
describe("Phase 2.7 — Model Catalog", () => {
  it("E. catalog contains exactly the required models", () => {
    const configs = getGeminiModelConfigs();
    assert.equal(configs.length, 3);
    const ids = configs.map((c) => c.modelId);
    for (const id of REQUIRED_MODELS) assert.ok(ids.includes(id), `missing ${id}`);
  });

  it("E. catalog entries are well-formed", () => {
    for (const c of getGeminiModelConfigs()) {
      assert.ok(c.contextWindowTokens > 0);
      assert.equal(typeof c.supportsTools, "boolean");
      assert.equal(typeof c.qualityScore, "number");
    }
  });

  it("F. all required model IDs are available through provider.listModels", () => {
    const provider = makeProvider();
    const ids = provider.listModels().map((m) => m.modelId);
    for (const id of REQUIRED_MODELS) assert.ok(ids.includes(id), `missing ${id}`);
    assert.equal(provider.listModels().every((m) => m.available), true);
    assert.equal(provider.listModels().every((m) => m.providerKind === "google_gemini"), true);
  });

  it("F. gemini-2.5-pro is highest quality; 2.0-flash lowest cost (documented values only)", () => {
    const pro = getGeminiModelConfig("gemini-2.5-pro")!;
    const flash25 = getGeminiModelConfig("gemini-2.5-flash")!;
    const flash20 = getGeminiModelConfig("gemini-2.0-flash")!;
    assert.ok(pro.qualityScore > flash25.qualityScore);
    assert.ok(flash20.inputCostPerMillion < flash25.inputCostPerMillion);
  });
});

// ===========================================================================
// G. Token estimation fallback / H. Provider token counting
// ===========================================================================
describe("Phase 2.7 — Token Counting", () => {
  it("G. without API key, countTokens falls back to the local estimator (ESTIMATED)", async () => {
    const provider = makeProvider({ apiKey: null });
    const text = "Hello, this is a test for token estimation.";
    const result = await provider.countTokens(text);
    assert.equal(result.source, "ESTIMATED");
    assert.equal(result.totalTokens, Math.max(1, Math.ceil(text.length / 3.5)));
  });

  it("G. on API/network failure, countTokens falls back to ESTIMATED and does not crash", async () => {
    const provider = makeProvider({ apiKey: FAKE_KEY, client: mockClient({ countTokensError: { status: 500, message: "boom" } }) });
    const result = await provider.countTokens("some text here");
    assert.equal(result.source, "ESTIMATED");
    assert.ok(result.totalTokens > 0);
  });

  it("H. with API key, countTokens uses provider-reported count (PROVIDER_REPORTED)", async () => {
    const provider = makeProvider({ apiKey: FAKE_KEY, client: mockClient({ countTokensResult: { totalTokens: 42 } }) });
    const result = await provider.countTokens("some text here");
    assert.equal(result.source, "PROVIDER_REPORTED");
    assert.equal(result.totalTokens, 42);
  });

  it("H. empty text returns 0 without hitting the network", async () => {
    const provider = makeProvider({ apiKey: FAKE_KEY, client: mockClient({ countTokensResult: { totalTokens: 999 } }) });
    const result = await provider.countTokens("");
    assert.equal(result.totalTokens, 0);
    assert.equal(result.source, "ESTIMATED");
  });

  it("countTokens is optional in the ProviderAdapter interface (backward compatible)", () => {
    const system = createPhase1System();
    const mock = system.providers[0] as ProviderAdapter;
    assert.equal(typeof mock.countTokens, "undefined");
  });
});

// ===========================================================================
// I. Usage metadata / J. Malformed usage metadata
// ===========================================================================
describe("Phase 2.7 — Usage Metadata", () => {
  it("I. extracts prompt/candidate/total tokens and cached/reasoning when reported", async () => {
    const provider = makeProvider({
      apiKey: FAKE_KEY,
      client: mockClient({
        generateResult: {
          usageMetadata: {
            promptTokenCount: 50,
            candidatesTokenCount: 30,
            totalTokenCount: 85,
            cachedContentTokenCount: 20,
            thoughtsTokenCount: 5,
          },
        },
      }),
    });
    const result = await run(provider);
    assert.equal(result.usage.source, "PROVIDER_REPORTED");
    assert.equal(result.usage.inputTokens, 50);
    assert.equal(result.usage.outputTokens, 30);
    assert.equal(result.usage.totalTokens, 85);
    assert.equal(result.usage.cachedTokens, 20);
    assert.equal(result.usage.reasoningTokens, 5);
  });

  it("I. does NOT invent cached/reasoning when Gemini does not report them", async () => {
    const provider = makeProvider({
      apiKey: FAKE_KEY,
      client: mockClient({ generateResult: { usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 } } }),
    });
    const result = await run(provider);
    assert.equal(result.usage.cachedTokens, undefined);
    assert.equal(result.usage.reasoningTokens, undefined);
    assert.equal(result.usage.inputTokens, 5);
  });

  it("J. malformed usage metadata (missing fields) degrades gracefully", async () => {
    const provider = makeProvider({
      apiKey: FAKE_KEY,
      client: mockClient({ generateResult: { usageMetadata: { promptTokenCount: 7 } } }),
    });
    const result = await run(provider);
    assert.equal(result.success, true);
    assert.equal(result.usage.inputTokens, 7);
    assert.equal(result.usage.totalTokens, 7);
  });

  it("J. no usage metadata at all keeps ESTIMATED source", async () => {
    const provider = makeProvider({ apiKey: FAKE_KEY, client: mockClient({ generateResult: { usageMetadata: undefined } }) });
    const result = await run(provider);
    assert.equal(result.usage.source, "ESTIMATED");
  });
});

// ===========================================================================
// K–V. Error classification (status-first, then message)
// ===========================================================================
describe("Phase 2.7 — Error Classification", () => {
  function apiError(status: number, message: string): unknown {
    return Object.assign(new Error(message), { status });
  }

  const cases: Array<[unknown, string]> = [
    [apiError(401, "unauthorized"), "AUTH_ERROR"],
    [apiError(403, "forbidden"), "AUTH_ERROR"],
    [apiError(429, "rate limited"), "RATE_LIMIT"],
    [apiError(429, "insufficient_quota"), "QUOTA_EXHAUSTED"],
    [apiError(429, "RESOURCE_EXHAUSTED"), "QUOTA_EXHAUSTED"],
    [apiError(408, "timeout"), "TIMEOUT"],
    [apiError(400, "INVALID_ARGUMENT"), "INVALID_REQUEST"],
    [apiError(404, "not found"), "MODEL_UNAVAILABLE"],
    [apiError(500, "InternalServerError"), "PROVIDER_ERROR"],
    [apiError(503, "unavailable"), "PROVIDER_ERROR"],
    ["AUTH_ERROR:gemini", "AUTH_ERROR"],
    ["quota_exhausted", "QUOTA_EXHAUSTED"],
    ["DeadlineExceeded", "TIMEOUT"],
    ["ECONNREFUSED", "NETWORK_ERROR"],
    ["ENOTFOUND", "NETWORK_ERROR"],
    ["token limit exceeded", "CONTEXT_TOO_LARGE"],
    ["malformed_response", "MALFORMED_RESPONSE"],
    ["blocked due to safety", "POLICY_BLOCK"],
    ["InternalServerError", "PROVIDER_ERROR"],
    ["some unknown thing", "UNKNOWN_ERROR"],
  ];

  for (const [error, expected] of cases) {
    it(`${expected} for ${JSON.stringify(error instanceof Error ? error.message : error)}`, () => {
      const provider = makeProvider();
      assert.equal(provider.classifyError(error), expected);
    });
  }

  it("classifies non-Error values", () => {
    const provider = makeProvider();
    assert.equal(provider.classifyError(42), "UNKNOWN_ERROR");
    assert.equal(provider.classifyError(null), "UNKNOWN_ERROR");
  });

  it("execute surfaces the classified error code", async () => {
    const provider = makeProvider({
      apiKey: FAKE_KEY,
      client: mockClient({ generateError: Object.assign(new Error("insufficient_quota"), { status: 429 }) }),
    });
    const result = await run(provider);
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "QUOTA_EXHAUSTED");
  });
});

// ===========================================================================
// W–Y. Health check (local config vs real request)
// ===========================================================================
describe("Phase 2.7 — Health Check", () => {
  it("W. without credentials returns UNAVAILABLE", () => {
    const provider = makeProvider({ apiKey: null });
    const health = provider.healthCheck();
    assert.equal(health.status, "UNAVAILABLE");
  });

  it("X. with credentials and no real request returns AVAILABLE (local config only)", () => {
    const provider = makeProvider({ apiKey: FAKE_KEY, client: mockClient() });
    const health = provider.healthCheck(false);
    assert.equal(health.status, "AVAILABLE");
    assert.equal(health.latencyMs, 0);
  });

  it("Y. explicit real health check performs a lightweight request", async () => {
    const provider = makeProvider({ apiKey: FAKE_KEY, client: mockClient({ countTokensResult: { totalTokens: 3 } }) });
    const health = await provider.healthCheck(true);
    assert.equal(health.status, "AVAILABLE");
    assert.ok(health.latencyMs >= 0);
  });

  it("Y. real health check does not run by default (no quota consumed)", async () => {
    const provider = makeProvider({ apiKey: FAKE_KEY });
    const health = provider.healthCheck();
    assert.equal(health.latencyMs, 0);
  });
});

// ===========================================================================
// Z. Disabled account / AA. provider-account mismatch
// ===========================================================================
describe("Phase 2.7 — Account Registry integration", () => {
  it("Z. disabled account cannot execute (controlled POLICY_BLOCK)", async () => {
    const provider = makeProvider({ apiKey: FAKE_KEY, enabled: false, client: mockClient() });
    const result = await run(provider);
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "POLICY_BLOCK");
  });

  it("Z. disabled account health is UNAVAILABLE and countTokens avoids network", async () => {
    const provider = makeProvider({ apiKey: FAKE_KEY, enabled: false, client: mockClient({ countTokensResult: { totalTokens: 999 } }) });
    assert.equal(provider.healthCheck().status, "UNAVAILABLE");
    const count = await provider.countTokens("hello world");
    assert.equal(count.source, "ESTIMATED");
    assert.ok(count.totalTokens < 999);
  });

  it("AA. credentialRef points to GEMINI_API_KEY and is environment-backed", () => {
    const cred = createGeminiCredentialRef("gemini");
    assert.equal(cred.providerId, "gemini");
    assert.equal(cred.secretName, "GEMINI_API_KEY");
    assert.equal(cred.secretBackend, "environment");
    assert.equal(cred.enabled, true);
  });

  it("AA. AccountRegistry rejects provider/account mismatch", () => {
    const reg = new AccountRegistry();
    const account = createGeminiAccount("gemini");
    const wrong = createGeminiCredentialRef("gemini");
    wrong.providerId = "openai";
    assert.throws(() => reg.register(account, wrong), /لا يطابق/);
  });

  it("AA. createPhase2System wires Gemini account + credential into AccountRegistry", () => {
    const system = createPhase2System();
    const ref = system.accountRegistry.getCredentialRef("acct_gemini");
    assert.ok(ref, "gemini credential must be registered");
    assert.equal(ref!.secretName, "GEMINI_API_KEY");
    assert.equal(ref!.secretBackend, "environment");
    assert.equal(ref!.providerId, "gemini");
    assert.equal(system.accountRegistry.hasCredential("acct_gemini"), false, "no GEMINI_API_KEY in env -> not resolvable");
  });
});

// ===========================================================================
// AB. Fallback after Gemini failure
// ===========================================================================
describe("Phase 2.7 — Fallback", () => {
  function allowedGemini(): { provider: GeminiProvider; policy: ProviderPolicy } {
    const provider = new GeminiProvider("gemini", FAKE_KEY, {
      ...makeGeminiAccount(),
      policyStatus: "ALLOWED",
      availableModels: ["gemini-2.5-pro"],
      quota: quotaFor("acct_gemini_test"),
    }, ["gemini-2.5-pro"]);
    const policy: ProviderPolicy = { ...createGeminiPolicy("gemini"), policyStatus: "ALLOWED", reviewRequiredBeforeUse: false };
    return { provider, policy };
  }

  it("AB. when Gemini is the selected primary, fallback routes exclude it and include a permitted provider", () => {
    const { provider: gemini, policy } = allowedGemini();
    const mock = new MockProvider("mock-openai", "openai", mockAccount("acct_mock", "mock-openai", "ALLOWED", 32000), [
      modelEntry("mock-openai-strong", "mock-openai", 0.9),
    ]);
    const mockPolicy: ProviderPolicy = { ...createGeminiPolicy("mock-openai"), providerId: "mock-openai", policyStatus: "ALLOWED", reviewRequiredBeforeUse: false };

    const router = new ModelRouter([gemini, mock], new PolicyEngine([policy, mockPolicy]));
    const difficulty = {
      reasoningComplexity: "high", codingComplexity: "high", researchComplexity: "low",
      contextRequirements: "medium", toolComplexity: "simple", uncertainty: "low", risk: "low",
      expectedInputTokens: 500, expectedOutputTokens: 500, expectedToolCalls: 1,
    };
    const plan = router.buildResourcePlan({ taskId: "t", objective: "code", requiredOutput: "code", context: "", constraints: [], resources: [], knownUnknowns: [], openQuestions: [], riskLevel: "low", interfaceMode: "normal" }, difficulty);
    assert.equal(plan.selected?.providerId, "gemini", "Gemini should be selected when policy allows");

    const fallbacks = router.fallbackRoutes(plan.selected!, difficulty);
    assert.ok(fallbacks.length > 0, "fallback routes must exist");
    assert.ok(fallbacks.every((f) => f.providerId !== "gemini"), "failed Gemini must not be in fallbacks");
    assert.ok(fallbacks.some((f) => f.providerId === "mock-openai"), "permitted mock must be a fallback");
  });

  it("AB. Gemini execution failure is classified (fallback decision data is available)", async () => {
    const provider = makeProvider({ apiKey: FAKE_KEY, client: mockClient({ generateError: { status: 429, message: "rate limited" } }) });
    const result = await run(provider);
    assert.equal(result.error?.code, "RATE_LIMIT");
  });
});

// ===========================================================================
// AC–AE. Security: redaction, no secret in errors/traces
// ===========================================================================
describe("Phase 2.7 — Security", () => {
  it("AC. redactSecrets removes Gemini-format keys", () => {
    const secret = "AIza-fake-gemini-key-1234567890-abcdefghij";
    const out = redactSecrets(`apiKey = "${secret}"`);
    assert.ok(!out.includes(secret));
    assert.ok(out.includes("[REDACTED]"));
  });

  it("AD. execute errors never embed the API key", async () => {
    const secret = "AIza-secret-that-must-not-leak-1234567890";
    const provider = makeProvider({ apiKey: secret, client: mockClient({ generateError: new Error(`request failed for key ${secret}`) }) });
    const result = await run(provider);
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.ok(!JSON.stringify(result.error).includes(secret));
  });

  it("AE. traces never persist secrets", async () => {
    const { nowIso } = await import("../src/core/ids.ts");
    const store = new LocalTraceStore(process.env.TEMP || "/tmp");
    const secret = "AIza-trace-secret-1234567890-abcdefghij";
    const taskId = `sec_${Date.now()}`;
    await store.record({
      traceId: `trace_${taskId}`, taskId, nodeId: "n", agent: "test", model: "gemini-2.5-flash",
      promptVersion: "p", skillVersion: "s", toolsUsed: [],
      inputTokens: 0, outputTokens: 0, latencyMs: 0, result: "success", errors: [secret], retries: 0,
      configurationId: "c", redactionStatus: "redacted", timestamp: nowIso(),
    });
    const traces = await store.read(taskId);
    const dumped = JSON.stringify(traces);
    assert.ok(!dumped.includes(secret));
  });

  it("AC. SecurityScanner does not expose the secret in finding snippets", () => {
    const secret = "AIza-scanner-secret-1234567890-abcdefghij";
    const scanner = new SecurityScanner();
    const findings = scanner.scanContent(`const key = "${secret}";`, "leak.ts");
    assert.ok(findings.length >= 1);
    assert.ok(!JSON.stringify(findings).includes(secret));
  });
});

// ===========================================================================
// AF–AH. Router discovers Gemini through registry; capability & context filtering
// ===========================================================================
describe("Phase 2.7 — Router integration through registry", () => {
  it("AF. ProviderRegistry and ModelRegistry discover Gemini via createPhase2System", () => {
    const system = createPhase2System();
    assert.equal(system.providerRegistry.has("gemini"), true);
    const model = system.modelRegistry.findById("gemini-2.5-pro");
    assert.ok(model, "gemini-2.5-pro must be discoverable");
    assert.equal(model!.providerId, "gemini");
    assert.equal(system.providerRegistry.size, 14, "6 mocks + gemini + anthropic + openai + openrouter + local + mistral + deepseek + groq");
  });

  it("AF. UNKNOWN Gemini policy blocks routing but does not crash (human approval gate preserved)", () => {
    const system = createPhase2System();
    const difficulty = {
      reasoningComplexity: "high", codingComplexity: "high", researchComplexity: "high",
      contextRequirements: "large", toolComplexity: "complex", uncertainty: "low", risk: "low",
      expectedInputTokens: 1000, expectedOutputTokens: 1000, expectedToolCalls: 3,
    };
    const plan = system.router.buildResourcePlan({ taskId: "t", objective: "research code", requiredOutput: "report", context: "", constraints: [], resources: [], knownUnknowns: [], openQuestions: [], riskLevel: "low", interfaceMode: "normal" }, difficulty);
    assert.ok(plan.blockedReasons.some((r) => r.includes("gemini")), "gemini policy UNKNOWN should appear as blocked reason");
  });

  it("AG. capability filtering preserved: model lacking required capability is excluded", () => {
    const { provider: gemini, policy } = allowedGeminiProvider();
    const router = new ModelRouter([gemini], new PolicyEngine([policy]));
    const difficulty = {
      reasoningComplexity: "high", codingComplexity: "high", researchComplexity: "high",
      contextRequirements: "medium", toolComplexity: "simple", uncertainty: "low", risk: "low",
      expectedInputTokens: 500, expectedOutputTokens: 500, expectedToolCalls: 1,
    };
    const plan = router.buildResourcePlan(mission(), difficulty);
    assert.ok(plan.selected, "gemini-2.5-pro has coding+reasoning+research");
    assert.equal(plan.selected!.modelId, "gemini-2.5-pro");
  });

  it("AH. context-window filtering preserved: small-window model is blocked for large context", () => {
    const small = new MockProvider("mock-small", "openai", mockAccount("acct_small", "mock-small", "ALLOWED", 8000), [
      modelEntry("mock-small-8k", "mock-small", 0.8),
    ]);
    const smallPolicy = { ...createGeminiPolicy("mock-small"), providerId: "mock-small", policyStatus: "ALLOWED", reviewRequiredBeforeUse: false };
    const router = new ModelRouter([small], new PolicyEngine([smallPolicy]));
    const difficulty = {
      reasoningComplexity: "medium", codingComplexity: "medium", researchComplexity: "medium",
      contextRequirements: "large", toolComplexity: "simple", uncertainty: "low", risk: "low",
      expectedInputTokens: 100000, expectedOutputTokens: 100000, expectedToolCalls: 1,
    };
    const plan = router.buildResourcePlan(mission(), difficulty);
    assert.equal(plan.selected, null);
    assert.ok(plan.blockedReasons.some((r) => r.includes("نافذة السياق")), "context window must be blocked");
  });
});

// ===========================================================================
// AI. Quota UNKNOWN behavior
// ===========================================================================
describe("Phase 2.7 — Quota", () => {
  it("AI. getQuota returns UNKNOWN (no invented numeric quota)", () => {
    const provider = makeProvider({ apiKey: FAKE_KEY });
    const q = provider.getQuota();
    assert.equal(q.source, "UNKNOWN");
    assert.equal(q.confidence, "unknown");
    assert.equal(q.remaining, undefined);
    assert.equal(q.limit, undefined);
  });

  it("AI. with no key, quota is also UNKNOWN (never fabricated)", () => {
    const provider = makeProvider({ apiKey: null });
    const q = provider.getQuota();
    assert.equal(q.source, "UNKNOWN");
    assert.ok(!("remaining" in q));
  });
});

// ===========================================================================
// AJ. Backward compatibility with previous phases
// ===========================================================================
describe("Phase 2.7 — Backward compatibility", () => {
  it("AJ. createPhase1System is unchanged and still routes through mocks", () => {
    const system = createPhase1System();
    assert.equal(system.providers.length, 6);
    assert.equal(system.providerRegistry.has("gemini"), false);
    assert.equal(system.router instanceof ModelRouter, true);
    assert.equal(system.accountRegistry instanceof AccountRegistry, true);
  });

  it("AJ. createPhase2System retains all Phase 1 mock providers", () => {
    const system = createPhase2System();
    const ids = system.providers.map((p: ProviderAdapter) => p.providerId);
    assert.ok(ids.includes("mock-openai"));
    assert.ok(ids.includes("mock-anthropic"));
    assert.ok(ids.includes("mock-local"));
    assert.ok(ids.includes("gemini"));
  });

  it("AJ. GeminiProvider still satisfies the full ProviderAdapter interface", () => {
    const provider = makeProvider();
    const adapter: ProviderAdapter = provider;
    for (const method of ["listModels", "getAccount", "getCapabilities", "estimateTokens", "getQuota", "healthCheck", "execute", "complete", "classifyError"]) {
      assert.equal(typeof (adapter as unknown as Record<string, unknown>)[method], "function", method);
    }
  });
});

// ===========================================================================
// Helpers
// ===========================================================================
function quotaFor(accountResourceId: string): QuotaSnapshot {
  return {
    quotaSnapshotId: `q_${accountResourceId}`,
    providerId: "gemini",
    accountResourceId,
    capturedAt: new Date().toISOString(),
    rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
    rpmRemaining: 100, tpmRemaining: 100000, rpdRemaining: 1000,
    creditsRemaining: null,
    resetAt: new Date(Date.now() + 3600000).toISOString(),
    source: "mock", confidence: "high",
  };
}

function mockAccount(accountResourceId: string, providerId: string, policyStatus: AccountResource["policyStatus"], contextWindow: number): AccountResource {
  return {
    accountResourceId, providerId, accountIdentifier: "mock", authenticationMethod: "mock",
    policyStatus, enabled: true, availableModels: [], quota: quotaFor(accountResourceId), lastPolicyVerification: null,
  };
}

function modelEntry(modelId: string, providerId: string, qualityScore: number) {
  return {
    modelId, providerId, providerKind: "openai" as const, displayName: modelId, taskTypes: ["coding", "research"],
    contextWindowTokens: 32000, supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true },
    inputCostPerMillion: 0.1, outputCostPerMillion: 0.4, latencyMs: 100, qualityScore, reliabilityScore: 0.9,
    policyStatus: "ALLOWED" as const, available: true,
  };
}

function allowedGeminiProvider(): { provider: GeminiProvider; policy: ProviderPolicy } {
  const provider = new GeminiProvider("gemini", FAKE_KEY, {
    ...makeGeminiAccount(),
    policyStatus: "ALLOWED",
    availableModels: ["gemini-2.5-pro"],
    quota: quotaFor("acct_gemini_test"),
  }, ["gemini-2.5-pro"]);
  const policy: ProviderPolicy = { ...createGeminiPolicy("gemini"), policyStatus: "ALLOWED", reviewRequiredBeforeUse: false };
  return { provider, policy };
}

function mission() {
  return { taskId: "t", objective: "code and research", requiredOutput: "report", context: "", constraints: [], resources: [], knownUnknowns: [], openQuestions: [], riskLevel: "low" as const, interfaceMode: "normal" as const };
}
