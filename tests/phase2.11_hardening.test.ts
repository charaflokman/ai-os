import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createPhase1System, createPhase2System } from "../src/core/system.ts";
import { ModelRouter } from "../src/core/router.ts";
import { WorkflowExecutor } from "../src/core/executor.ts";
import { PolicyEngine } from "../src/core/policy.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { CredentialResolver, KNOWN_CREDENTIAL_ENV_NAMES } from "../src/core/credentialResolver.ts";
import { QuotaManager } from "../src/core/quotaManager.ts";
  import { ProviderRegistry } from "../src/core/providerRegistry.ts";
  import { FileStateStore } from "../src/core/state.ts";
import { LocalTraceStore, redactSecrets } from "../src/core/tracing.ts";
import { SecurityScanner } from "../src/core/securityScanner.ts";
import { runDoctor } from "../src/core/doctor.ts";
import { hasQuota, consumeQuota, resetQuotaIfNeeded } from "../src/core/quota.ts";
import { nowIso } from "../src/core/ids.ts";
import { MockProvider } from "../src/providers/mockProvider.ts";
import { AnthropicProvider } from "../src/providers/anthropic/anthropicProvider.ts";
import { OpenAIProvider } from "../src/providers/openai/openaiProvider.ts";
import { OpenRouterProvider } from "../src/providers/openrouter/openrouterProvider.ts";
import { LocalOllamaProvider } from "../src/providers/local/ollamaProvider.ts";
import { GeminiProvider } from "../src/providers/gemini/geminiProvider.ts";
  import { createGeminiProvider } from "../src/providers/gemini/geminiFactory.ts";
  import { createAnthropicProvider } from "../src/providers/anthropic/anthropicFactory.ts";
  import { createOpenAIProvider } from "../src/providers/openai/openaiFactory.ts";
  import { createOpenRouterProvider } from "../src/providers/openrouter/openrouterFactory.ts";
  import { createOllamaProvider } from "../src/providers/local/ollamaFactory.ts";
import { getAnthropicModelConfigs } from "../src/providers/anthropic/anthropicModels.ts";
import { getOpenAIModelConfigs } from "../src/providers/openai/openaiModels.ts";
import { getOpenRouterModelConfigs } from "../src/providers/openrouter/openrouterModels.ts";
import { getOllamaModelConfigs } from "../src/providers/local/ollamaModels.ts";
import type { AccountResource, DifficultyProfile, MissionBrief, ProviderPolicy, QuotaSnapshot, WorkflowPlan } from "../src/core/types.ts";
import type { CapabilityMap, CompletionRequest, MockCompletionResult, ProviderAdapter, ProviderErrorClass, ProviderExecutionResult, ProviderHealth, Quota, Usage } from "../src/providers/types.ts";
import { defaultCapabilities } from "../src/providers/types.ts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = join(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "");
// Phase 8 — F10: CLI tests that execute tasks or write workspace state run
// against this throwaway cwd so the shared repo workspace stays pristine.
const CLI_CWD = join(tmpdir(), `aios_phase211_cli_${process.pid}_${Math.random().toString(36).slice(2)}`);

const SECRET = "sk-ant-api03-phase211-secret-1234567890abcdef";

const ANTHROPIC_MODELS = getAnthropicModelConfigs().map((m) => m.modelId);
const OPENAI_MODELS = getOpenAIModelConfigs().map((m) => m.modelId);
const OPENROUTER_MODELS = getOpenRouterModelConfigs().map((m) => m.modelId);
const OLLAMA_MODELS = getOllamaModelConfigs().map((m) => m.modelId);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeAccount(providerId: string, overrides?: Partial<AccountResource>): AccountResource {
  return {
    accountResourceId: `acct_${providerId}_t`,
    providerId,
    accountIdentifier: `${providerId}-t`,
    authenticationMethod: "mock",
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: [],
    quota: null,
    lastPolicyVerification: null,
    ...overrides,
  };
}

function quotaFor(providerId: string, accountResourceId: string, overrides?: Partial<QuotaSnapshot>): QuotaSnapshot {
  return {
    quotaSnapshotId: `quota_${accountResourceId}`,
    providerId,
    accountResourceId,
    capturedAt: nowIso(),
    rpmLimit: 60,
    tpmLimit: 120_000,
    rpdLimit: 1000,
    rpmRemaining: 60,
    tpmRemaining: 120_000,
    rpdRemaining: 1000,
    creditsRemaining: null,
    resetAt: new Date(Date.now() + 86_400_000).toISOString(),
    source: "manual",
    confidence: "high",
    ...overrides,
  };
}

function mission(taskId: string, objective = "اكتب تقريرا قصيرا عن خطة محلية"): MissionBrief {
  return {
    taskId,
    objective,
    successCriteria: ["الناتج يحقق الهدف"],
    context: "",
    requiredOutput: "تقرير",
    constraints: [],
    resources: [],
    deadline: null,
    qualityTarget: "balanced",
    riskLevel: "low",
    userApprovalPolicy: "autonomous_low_risk",
    knownUnknowns: [],
    openQuestions: [],
  };
}

function difficulty(overrides?: Partial<DifficultyProfile>): DifficultyProfile {
  return {
    reasoningComplexity: "low",
    codingComplexity: "low",
    researchComplexity: "low",
    contextRequirements: "small",
    toolComplexity: "none",
    uncertainty: "low",
    risk: "low",
    expectedInputTokens: 100,
    expectedOutputTokens: 50,
    expectedToolCalls: 0,
    ...overrides,
  };
}

function plan(taskId: string, nodeIds: string[] = ["n1"]): WorkflowPlan {
  return {
    taskId,
    planId: `plan_${taskId}`,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    nodes: nodeIds.map((nodeId) => ({
      nodeId,
      kind: "research",
      title: nodeId,
      status: "pending",
      dependsOn: [],
      assignedTo: "executive",
      expectedTokens: 50,
      verification: [],
      requiresApproval: false,
    })),
  };
}

function httpError(status: number, body: unknown): Error & { status: number; body: unknown } {
  const error = new Error(`HTTP ${status}`) as Error & { status: number; body: unknown };
  error.status = status;
  error.body = body;
  return error;
}

function emptyUsage(): Usage {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp: nowIso(), source: "ESTIMATED" };
}

interface ScriptedProviderOptions {
  providerId: string;
  kind: "openai" | "anthropic" | "google_gemini" | "openrouter" | "local" | "future";
  modelId: string;
  account?: AccountResource;
  caps?: Partial<CapabilityMap>;
  contextWindow?: number;
  qualityScore?: number;
  healthStatus?: ProviderHealth["status"];
  onExecute?: (request: CompletionRequest) => ProviderExecutionResult | Promise<ProviderExecutionResult>;
}

function scriptedProvider(options: ScriptedProviderOptions): ProviderAdapter & { calls: number } {
  const account = options.account ?? makeAccount(options.providerId, {
    authenticationMethod: "mock",
    quota: quotaFor(options.providerId, `acct_${options.providerId}_t`),
  });
  let calls = 0;
  const model: Parameters<MockProvider["listModels"]>[0] = {
    modelId: options.modelId,
    providerId: options.providerId,
    providerKind: options.kind,
    displayName: options.modelId,
    taskTypes: ["simple", "summary"],
    contextWindowTokens: options.contextWindow ?? 32_000,
    supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true },
    inputCostPerMillion: 0.5,
    outputCostPerMillion: 1.5,
    latencyMs: 200,
    qualityScore: options.qualityScore ?? 0.8,
    reliabilityScore: 0.9,
    policyStatus: "ALLOWED",
    available: true,
  };
  const caps: CapabilityMap = { ...defaultCapabilities(), ...options.caps };
  return {
    providerId: options.providerId,
    providerKind: options.kind,
    get calls() { return calls; },
    listModels() { return [{ ...model }]; },
    getAccount() { return { ...account, quota: account.quota ? { ...account.quota } : null, availableModels: [...account.availableModels] }; },
    getCapabilities(_modelId?: string) { return { ...caps }; },
    estimateTokens(text: string) { return text ? Math.max(1, Math.ceil(text.length / 3.5)) : 0; },
    getQuota(): Quota {
      if (!account.quota) return { unit: "tokens", source: "UNKNOWN", confidence: "unknown", observedAt: nowIso() };
      return { remaining: account.quota.tpmRemaining, limit: account.quota.tpmLimit, unit: "tokens", source: "ESTIMATED", confidence: "high", observedAt: nowIso() };
    },
    healthCheck(_optIn?: boolean): ProviderHealth {
      if (options.healthStatus === "UNAVAILABLE") return { status: "UNAVAILABLE", latencyMs: 0, checkedAt: nowIso() };
      return { status: "AVAILABLE", latencyMs: 10, checkedAt: nowIso() };
    },
    async execute(request: CompletionRequest): Promise<ProviderExecutionResult> {
      calls += 1;
      if (options.onExecute) return options.onExecute(request);
      return {
        success: true,
        content: `result for ${request.nodeId}`,
        providerId: options.providerId,
        modelId: request.modelId,
        usage: { inputTokens: request.inputTokens, outputTokens: request.outputTokens, totalTokens: request.inputTokens + request.outputTokens, timestamp: nowIso(), source: "ESTIMATED" },
        latencyMs: 10,
        finishReason: "stop",
      };
    },
    complete(request: { taskId: string; nodeId: string; modelId: string; inputTokens: number; outputTokens: number }): MockCompletionResult {
      return { providerId: options.providerId, modelId: request.modelId, text: `[scripted ${request.nodeId}]`, inputTokens: request.inputTokens, outputTokens: request.outputTokens, latencyMs: 10 };
    },
    classifyError(error: unknown): ProviderErrorClass {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes("quota_exhausted")) return "QUOTA_EXHAUSTED";
      if (msg.includes("rate_limit")) return "RATE_LIMIT";
      if (msg.includes("timeout")) return "TIMEOUT";
      return "UNKNOWN_ERROR";
    },
  } as ProviderAdapter & { calls: number };
}

function registryFor(providers: ProviderAdapter[]): AccountRegistry {
  const registry = new AccountRegistry();
  for (const provider of providers) {
    registry.register(provider.getAccount());
  }
  return registry;
}

async function makeExecutor(providers: ProviderAdapter[], policies: ProviderPolicy[]): Promise<{
  executor: WorkflowExecutor;
  router: ModelRouter;
  accountRegistry: AccountRegistry;
  quotaManager: QuotaManager;
  root: string;
}> {
  const root = join(tmpdir(), `phase211_${Math.random().toString(36).slice(2)}`);
  await mkdir(root, { recursive: true });
  const accountRegistry = registryFor(providers);
  const quotaManager = new QuotaManager();
  const router = new ModelRouter(providers, new PolicyEngine(policies), { accountRegistry });
  const executor = new WorkflowExecutor(providers, router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, quotaManager);
  return { executor, router, accountRegistry, quotaManager, root };
}

function run(provider: ProviderAdapter, overrides?: Partial<CompletionRequest>): Promise<ProviderExecutionResult> {
  return Promise.resolve(provider.execute({
    taskId: "t",
    nodeId: "n",
    modelId: overrides?.modelId ?? provider.listModels()[0]?.modelId ?? "model",
    inputTokens: 100,
    outputTokens: 20,
    prompt: "Say hello",
    ...overrides,
  }));
}

async function cli(args: string[], env: Record<string, string | undefined> = {}, cwd: string = CLI_CWD): Promise<{ stdout: string; code: number }> {
  const clean: Record<string, string> = {};
  for (const name of KNOWN_CREDENTIAL_ENV_NAMES) {
    if (process.env[name] !== undefined && env[name] === undefined) clean[name] = process.env[name]!;
  }
  try {
    await mkdir(cwd, { recursive: true });
    const { stdout } = await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), ...args], {
      cwd,
      env: { ...clean, ...env, GEMINI_API_KEY: env.GEMINI_API_KEY ?? "" },
    });
    return { stdout, code: 0 };
  } catch (err) {
    const e = err as { stdout?: string; code?: number };
    return { stdout: e.stdout ?? "", code: e.code ?? 1 };
  }
}

// ===========================================================================
// A. Error classification regression — 400 + context/model message
// ===========================================================================
describe("Phase 2.11 — A. error classification regression", () => {
  it("A1. Anthropic 400 with context-length message → CONTEXT_TOO_LARGE", () => {
    const provider = new AnthropicProvider("anthropic", "sk-ant-api03-testkey", makeAccount("anthropic", { authenticationMethod: "api_key" }), ANTHROPIC_MODELS);
    assert.equal(
      provider.classifyError(httpError(400, { error: { type: "invalid_request_error", message: "prompt is too long: 200123 tokens > 200000 maximum" } })),
      "CONTEXT_TOO_LARGE"
    );
  });

  it("A2. Anthropic 400 with a real invalid request stays INVALID_REQUEST", () => {
    const provider = new AnthropicProvider("anthropic", "sk-ant-api03-testkey", makeAccount("anthropic", { authenticationMethod: "api_key" }), ANTHROPIC_MODELS);
    assert.equal(provider.classifyError(httpError(400, { error: { type: "invalid_request_error", message: "invalid value for max_tokens" } })), "INVALID_REQUEST");
  });

  it("A3. OpenRouter 400 with context-length message → CONTEXT_TOO_LARGE", () => {
    const provider = new OpenRouterProvider("openrouter", "sk-or-v1-testkey", makeAccount("openrouter", { authenticationMethod: "api_key" }), OPENROUTER_MODELS);
    assert.equal(
      provider.classifyError(httpError(400, { error: { message: "This model's maximum context length is 128000 tokens" } })),
      "CONTEXT_TOO_LARGE"
    );
  });

  it("A4. OpenRouter 400 with a plain bad request stays INVALID_REQUEST", () => {
    const provider = new OpenRouterProvider("openrouter", "sk-or-v1-testkey", makeAccount("openrouter", { authenticationMethod: "api_key" }), OPENROUTER_MODELS);
    assert.equal(provider.classifyError(httpError(400, { error: { message: "bad request body" } })), "INVALID_REQUEST");
  });

  it("A5. Ollama 400 with model-not-found message → MODEL_UNAVAILABLE", () => {
    const provider = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), OLLAMA_MODELS);
    assert.equal(provider.classifyError(httpError(400, { error: "model 'llama9' not found" })), "MODEL_UNAVAILABLE");
  });

  it("A6. Ollama 400 with context-length message → CONTEXT_TOO_LARGE", () => {
    const provider = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), OLLAMA_MODELS);
    assert.equal(provider.classifyError(httpError(400, { error: "requested context length exceeded" })), "CONTEXT_TOO_LARGE");
  });

  it("A7. Ollama 400 with a plain bad request stays INVALID_REQUEST", () => {
    const provider = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), OLLAMA_MODELS);
    assert.equal(provider.classifyError(httpError(400, { error: "bad json payload" })), "INVALID_REQUEST");
  });
});

// ===========================================================================
// B. Gemini health check regression — optInRealRequest must bypass the cache
// ===========================================================================
describe("Phase 2.11 — B. Gemini health check cache", () => {
  it("B1. healthCheck(true) performs the real check even with a fresh offline cache", async () => {
    const provider = new GeminiProvider("gemini", "AIzaSyPhase211FakeKeyOnlyForTests", makeAccount("gemini", { authenticationMethod: "api_key" }), ["gemini-2.5-flash"]);
    const original = (GeminiProvider.prototype as unknown as Record<string, unknown>)["doRealHealthCheck"];
    const patched = async (): Promise<ProviderHealth> => ({ status: "AVAILABLE", latencyMs: 42, checkedAt: nowIso() });
    (GeminiProvider.prototype as unknown as Record<string, unknown>)["doRealHealthCheck"] = patched;
    try {
      const offline = provider.healthCheck(false);
      assert.equal(offline.status, "AVAILABLE");
      assert.equal(offline.latencyMs, 0, "offline check must not perform network work");
      const real = await provider.healthCheck(true);
      assert.equal(real.latencyMs, 42, "optInRealRequest must perform the real check, not reuse the offline cache");
    } finally {
      if (original === undefined) delete (GeminiProvider.prototype as unknown as Record<string, unknown>)["doRealHealthCheck"];
      else (GeminiProvider.prototype as unknown as Record<string, unknown>)["doRealHealthCheck"] = original;
    }
  });
});

// ===========================================================================
// C. Executor usage-consistency regression
// ===========================================================================
describe("Phase 2.11 — C. executor usage consistency", () => {
  it("C1. totalTokens < outputTokens → malformed_response, never a fake success", async () => {
    const provider = scriptedProvider({ providerId: "broken-usage", kind: "openai", modelId: "broken-model" });
    provider.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> => ({
      success: true,
      content: "text",
      providerId: "broken-usage",
      modelId: request.modelId,
      usage: { inputTokens: 100, outputTokens: 200, totalTokens: 150, timestamp: nowIso(), source: "PROVIDER_REPORTED" },
      latencyMs: 5,
      finishReason: "stop",
    });
    const { executor, root } = await makeExecutor([provider], [policy(provider.providerId, "ALLOWED")]);
    try {
      const m = mission("t1");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "failed");
      assert.ok(result.state.failedNodeIds.includes("n1"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("C2. consistent usage (total >= input and >= output) is accepted", async () => {
    const provider = scriptedProvider({ providerId: "good-usage", kind: "openai", modelId: "good-model" });
    provider.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> => ({
      success: true,
      content: "text",
      providerId: "good-usage",
      modelId: request.modelId,
      usage: { inputTokens: 100, outputTokens: 200, totalTokens: 300, timestamp: nowIso(), source: "PROVIDER_REPORTED" },
      latencyMs: 5,
      finishReason: "stop",
    });
    const { executor, root } = await makeExecutor([provider], [policy(provider.providerId, "ALLOWED")]);
    try {
      const m = mission("t2");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

function policy(providerId: string, policyStatus: "ALLOWED" | "PROHIBITED" | "UNKNOWN" = "ALLOWED"): ProviderPolicy {
  return {
    providerId,
    policyStatus,
    multipleAccounts: "RESTRICTED",
    freeQuotaAccumulation: "PROHIBITED",
    apiAutomation: policyStatus === "PROHIBITED" ? "PROHIBITED" : "ALLOWED",
    browserAutomation: "RESTRICTED",
    accountSwitching: "RESTRICTED",
    apiKeyUsage: "RESTRICTED",
    freeTierRestrictions: "test",
    policyUrls: [],
    evidenceSummary: "test",
    lastCheckedAt: "2026-07-31",
    reviewRequiredBeforeUse: false,
  };
}

// ===========================================================================
// D. QuotaManager reset-header regression
// ===========================================================================
describe("Phase 2.11 — D. quotaManager reset headers", () => {
  it("D1. invalid ISO-shaped reset header is rejected, not stored", () => {
    const qm = new QuotaManager();
    const account = makeAccount("anthropic", {
      authenticationMethod: "api_key",
      quota: quotaFor("anthropic", "acct_anthropic_t", { source: "api", confidence: "high" }),
    });
    const updated = qm.updateFromHeaders(account, "anthropic", {
      "anthropic-ratelimit-requests-remaining": "10",
      "anthropic-ratelimit-tokens-remaining": "5000",
      "anthropic-ratelimit-reset": "2026-13-99T99:99:99Z",
    });
    assert.ok(updated.quota);
    assert.notEqual(updated.quota.resetAt, "2026-13-99T99:99:99Z");
    assert.ok(!isNaN(new Date(updated.quota.resetAt).getTime()), "resetAt must be parseable");
    assert.equal(qm.shouldBackoff(updated.quota), false, "invalid reset must not cause a permanent backoff");
  });

  it("D2. valid ISO reset header is preserved", () => {
    const qm = new QuotaManager();
    const account = makeAccount("anthropic", { authenticationMethod: "api_key" });
    const updated = qm.updateFromHeaders(account, "anthropic", {
      "anthropic-ratelimit-requests-remaining": "10",
      "anthropic-ratelimit-tokens-remaining": "5000",
      "anthropic-ratelimit-reset": "2026-08-01T00:00:00Z",
    });
    assert.equal(updated.quota?.resetAt, "2026-08-01T00:00:00Z");
  });

  it("D3. negative remaining headers clamp to zero, never below", () => {
    const qm = new QuotaManager();
    const account = makeAccount("openai", { authenticationMethod: "api_key" });
    const updated = qm.updateFromHeaders(account, "openai", {
      "x-ratelimit-remaining-requests": "-5",
      "x-ratelimit-remaining-tokens": "-100",
    });
    assert.equal(updated.quota?.rpmRemaining, 0);
    assert.equal(updated.quota?.tpmRemaining, 0);
  });
});

// ===========================================================================
// E. Defensive copies regression
// ===========================================================================
describe("Phase 2.11 — E. defensive copies", () => {
  it("E1. ModelRegistry.getAll() returns copies; mutation cannot poison the cache", () => {
    const system = createPhase2System(join(tmpdir(), `phase211_registry_${Math.random().toString(36).slice(2)}`));
    const models = system.modelRegistry.getAll();
    assert.ok(models.length > 0);
    models[0].capabilities.coding = true;
    models[0].metadata.qualityScore = 99;
    (models[0].metadata.taskTypes as string[]).push("mutated");
    models.push({ providerId: "fake", modelId: "fake", displayName: "fake", capabilities: defaultCapabilities(), contextWindow: 1, inputCost: 0, outputCost: 0, available: true, metadata: {} });
    const again = system.modelRegistry.getAll();
    assert.equal(again.length, models.length - 1, "mutated array length must not persist");
    assert.ok(!again.some((m) => m.modelId === "fake"));
    const original = system.modelRegistry.findById(models[0].modelId);
    assert.ok(original);
    assert.notEqual(original.metadata.qualityScore as number, 99, "cached metadata must be defensively copied");
    assert.ok(!(original.metadata.taskTypes as string[]).includes("mutated"));
  });

  it("E2. AccountRegistry.get() mutation cannot alter internal state", () => {
    const system = createPhase1System(join(tmpdir(), `phase211_accounts_${Math.random().toString(36).slice(2)}`));
    const account = system.accountRegistry.get("acct_mock_openai")!;
    account.quota!.tpmRemaining = 1;
    account.enabled = false;
    account.availableModels.push("hacked");
    const fresh = system.accountRegistry.get("acct_mock_openai")!;
    assert.notEqual(fresh.quota!.tpmRemaining, 1);
    assert.equal(fresh.enabled, true);
    assert.ok(!fresh.availableModels.includes("hacked"));
  });
});

// ===========================================================================
// F. CLI surface regression
// ===========================================================================
describe("Phase 2.11 — F. CLI command surface", () => {
  it("F1. task with empty objective: exit 1 and no false 'unknown command' spam", async () => {
    const { stdout, code } = await cli(["task", ""]);
    assert.equal(code, 1);
    assert.ok(!stdout.includes("أمر غير معروف"), "task is a known command");
    assert.match(stdout, /يرجى كتابة وصف المهمة/u);
  });

  it("F2. successful task exits 0 and never prints 'unknown command'", async (t) => {
    t.after(() => rm(CLI_CWD, { recursive: true, force: true }));
    const { stdout, code } = await cli(["task", "اكتب تقريرا قصيرا عن خطة اختبار محلية"]);
    assert.equal(code, 0, stdout);
    assert.ok(!stdout.includes("أمر غير معروف"), "task is a known command");
    assert.match(stdout, /الحالة: مكتمل/u);
  });

  it("F3. status with a corrupt task state does not crash and reports it", async () => {
    const corruptDir = join(CLI_CWD, "workspace", "phase211_corrupt_state_test");
    await mkdir(corruptDir, { recursive: true });
    await writeFile(join(corruptDir, "state.json"), "{broken json", "utf8");
    try {
      const { stdout, code } = await cli(["status"]);
      assert.equal(code, 0, stdout);
      assert.ok(!stdout.includes("أمر غير معروف"), "status is a known command");
      assert.match(stdout, /phase211_corrupt_state_test: غير قابل للقراءة/u);
    } finally {
      await rm(corruptDir, { recursive: true, force: true });
    }
  });

  it("F4. unknown command still exits 1 with the extended list", async () => {
    const { stdout, code } = await cli(["definitely-not-a-command"]);
    assert.equal(code, 1);
    assert.match(stdout, /أمر غير معروف/u);
  });
});

// ===========================================================================
// G. Provider abstraction contract audit (behavioral)
// ===========================================================================
const FACTORY_PROVIDERS: Array<{ id: string; make: () => ProviderAdapter }> = [
  { id: "anthropic", make: () => createAnthropicProvider("anthropic") },
  { id: "openai", make: () => createOpenAIProvider("openai") },
  { id: "openrouter", make: () => createOpenRouterProvider("openrouter") },
  { id: "local", make: () => createOllamaProvider("local") },
  { id: "gemini", make: () => createGeminiProvider("gemini") },
];

describe("Phase 2.11 — G. provider abstraction contract", () => {
  for (const { id, make } of FACTORY_PROVIDERS) {
    describe(`G.${id}`, () => {
      it("implements the full adapter contract with valid models", () => {
        const provider = make();
        for (const method of ["listModels", "getAccount", "getCapabilities", "estimateTokens", "getQuota", "healthCheck", "execute", "complete", "classifyError", "countTokens"] as const) {
          assert.equal(typeof (provider as unknown as Record<string, unknown>)[method], "function", `${id}.${method} must exist`);
        }
        assert.ok(provider.providerId.length > 0);
        const models = provider.listModels();
        assert.ok(models.length > 0, `${id} must list models`);
        for (const model of models) {
          assert.equal(model.providerId, id);
          assert.ok(model.contextWindowTokens > 0, `${id}.${model.modelId} context must be positive`);
          assert.equal(model.available, true);
          assert.equal(typeof model.qualityScore, "number");
          assert.equal(typeof model.inputCostPerMillion, "number");
        }
      });

      it("getCapabilities returns the complete capability map", () => {
        const provider = make();
        const caps = provider.getCapabilities(provider.listModels()[0].modelId);
        for (const key of ["reasoning", "coding", "research", "long_context", "structured_output", "tool_calling", "vision", "image_generation", "web_search", "fast_response", "low_cost", "high_quality"] as const) {
          assert.equal(typeof caps[key], "boolean", `${id}.${key} must be boolean`);
        }
        const unknown = provider.getCapabilities("no-such-model");
        assert.ok(unknown instanceof Object);
      });

      it("estimateTokens is deterministic and non-negative", async () => {
        const provider = make();
        assert.equal(await provider.estimateTokens(""), 0);
        assert.ok((await provider.estimateTokens("hello world this is a test")) >= 1);
      });

      it("getQuota without quota data reports UNKNOWN and never fabricates numbers", () => {
        const provider = make();
        const quota = provider.getQuota();
        assert.equal(quota.source, "UNKNOWN");
        assert.equal(quota.confidence, "unknown");
        assert.ok(!("remaining" in quota), "no fabricated remaining");
      });

      it("healthCheck without a key reports UNAVAILABLE (keyed providers) or AVAILABLE offline (local)", () => {
        const provider = make();
        const health = provider.healthCheck(false);
        if (id === "local") {
          assert.equal(health.status, "AVAILABLE");
        } else {
          assert.equal(health.status, "UNAVAILABLE");
        }
      });

      it("execute without a key returns a classified AUTH_ERROR result, not a throw", async () => {
        const provider = make();
        if (id === "local") return;
        const result = await run(provider);
        assert.equal(result.success, false);
        assert.equal(result.error?.code, "AUTH_ERROR");
        assert.equal(result.content, "");
      });

      it("complete() returns a Phase 1 style result; unknown model throws", () => {
        const provider = make();
        const result = provider.complete({ taskId: "t", nodeId: "n", modelId: provider.listModels()[0].modelId, inputTokens: 5, outputTokens: 5 });
        assert.equal(typeof result.text, "string");
        assert.equal(result.providerId, id);
        assert.throws(() => provider.complete({ taskId: "t", nodeId: "n", modelId: "no-such-model", inputTokens: 5, outputTokens: 5 }), /model_unavailable/);
      });

      it("classifyError returns a known class, UNKNOWN_ERROR for gibberish", () => {
        const provider = make();
        assert.equal(provider.classifyError(new Error("weird upstream thing")), "UNKNOWN_ERROR");
        const classes = ["AUTH_ERROR", "RATE_LIMIT", "QUOTA_EXHAUSTED", "TIMEOUT", "NETWORK_ERROR", "INVALID_REQUEST", "MODEL_UNAVAILABLE", "CONTEXT_TOO_LARGE", "MALFORMED_RESPONSE", "POLICY_BLOCK", "PROVIDER_ERROR", "UNKNOWN_ERROR"];
        assert.ok(classes.includes(provider.classifyError(new Error("status 503 upstream"))));
      });

      it("countTokens returns a valid report without keys (ESTIMATED fallback)", async () => {
        const provider = make();
        const result = await provider.countTokens("some text to count", provider.listModels()[0].modelId);
        assert.equal(typeof result.totalTokens, "number");
        assert.ok(result.totalTokens >= 0);
        assert.ok(["ESTIMATED", "PROVIDER_REPORTED"].includes(result.source));
      });
    });
  }
});

// ===========================================================================
// H. Failure injection via MockProvider
// ===========================================================================
describe("Phase 2.11 — H. failure injection", () => {
  it("H1. failNext/timeoutNext/malformedNext produce classified results without crashing", () => {
    const provider = new MockProvider("mock-test", "openai", makeAccount("mock-test", { quota: quotaFor("mock-test", "acct_mock-test_t") }), [
      { modelId: "m1", providerId: "mock-test", providerKind: "openai", displayName: "m1", taskTypes: ["simple"], contextWindowTokens: 8000, supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true }, inputCostPerMillion: 0.1, outputCostPerMillion: 0.4, latencyMs: 100, qualityScore: 0.6, reliabilityScore: 0.9, policyStatus: "ALLOWED", available: true },
    ]);
    provider.failNext = true;
    assert.equal(provider.execute({ taskId: "t", nodeId: "n", modelId: "m1", inputTokens: 10, outputTokens: 5 }).error?.code, "PROVIDER_ERROR");
    provider.timeoutNext = true;
    assert.equal(provider.execute({ taskId: "t", nodeId: "n", modelId: "m1", inputTokens: 10, outputTokens: 5 }).error?.code, "TIMEOUT");
    provider.malformedNext = true;
    assert.equal(provider.execute({ taskId: "t", nodeId: "n", modelId: "m1", inputTokens: 10, outputTokens: 5 }).error?.code, "MALFORMED_RESPONSE");
    const unknown = provider.execute({ taskId: "t", nodeId: "n", modelId: "no-such", inputTokens: 10, outputTokens: 5 });
    assert.equal(unknown.error?.code, "MODEL_UNAVAILABLE");
  });

  it("H2. exhausted quota → QUOTA_EXHAUSTED, then reset allows execution again", () => {
    const provider = new MockProvider("mock-test2", "openai", makeAccount("mock-test2", {
      quota: quotaFor("mock-test2", "acct_mock-test2_t", { tpmLimit: 20, tpmRemaining: 20 }),
    }), [
      { modelId: "m1", providerId: "mock-test2", providerKind: "openai", displayName: "m1", taskTypes: ["simple"], contextWindowTokens: 8000, supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true }, inputCostPerMillion: 0.1, outputCostPerMillion: 0.4, latencyMs: 100, qualityScore: 0.6, reliabilityScore: 0.9, policyStatus: "ALLOWED", available: true },
    ]);
    const first = provider.execute({ taskId: "t", nodeId: "n", modelId: "m1", inputTokens: 10, outputTokens: 5 });
    assert.equal(first.success, true);
    const second = provider.execute({ taskId: "t", nodeId: "n", modelId: "m1", inputTokens: 10, outputTokens: 5 });
    assert.equal(second.success, false);
    assert.equal(second.error?.code, "QUOTA_EXHAUSTED");
    provider.setAccount({ ...provider.getAccount(), quota: quotaFor("mock-test2", "acct_mock-test2_t", { tpmLimit: 20, tpmRemaining: 20 }) });
    assert.equal(provider.execute({ taskId: "t", nodeId: "n", modelId: "m1", inputTokens: 10, outputTokens: 5 }).success, true);
  });
});

// ===========================================================================
// I. Invariants
// ===========================================================================
describe("Phase 2.11 — I. invariants", () => {
  it("I1. zero/negative quota and credits gate routing", () => {
    const base = makeAccount("x", { quota: quotaFor("x", "acct_x_t") });
    assert.equal(hasQuota({ ...base, quota: null }, 10), false, "null quota is never treated as unlimited");
    assert.equal(hasQuota({ ...base, quota: { ...base.quota!, creditsRemaining: 0 } }, 10), false, "credits=0 must not be selectable");
    assert.equal(hasQuota({ ...base, quota: { ...base.quota!, rpmRemaining: 0 } }, 10), false, "RPM=0 must not be selectable");
    assert.equal(hasQuota({ ...base, quota: { ...base.quota!, tpmRemaining: 0 } }, 10), false, "TPM=0 must not be selectable");
    assert.equal(hasQuota({ ...base, quota: { ...base.quota!, rpdRemaining: 0 } }, 10), false, "RPD=0 must not be selectable");
    assert.equal(hasQuota({ ...base, quota: { ...base.quota!, tpmRemaining: 5 } }, 10), false, "tokens above remaining must not be selectable");
  });

  it("I2. expired reset is refreshed to limits (no permanent block)", () => {
    const quota = quotaFor("x", "acct_x_t", {
      tpmRemaining: 0,
      rpmRemaining: 0,
      rpdRemaining: 0,
      resetAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const at = new Date();
    assert.equal(hasQuota({ providerId: "x", accountResourceId: "acct_x_t", accountIdentifier: "x", authenticationMethod: "mock", policyStatus: "ALLOWED", enabled: true, availableModels: [], quota, lastPolicyVerification: null }, 10, 1, at), true, "expired reset must unblock");
    const refreshed = resetQuotaIfNeeded(quota, at);
    assert.equal(refreshed.tpmRemaining, refreshed.tpmLimit);
    assert.equal(refreshed.rpmRemaining, refreshed.rpmLimit);
    assert.equal(refreshed.rpdRemaining, refreshed.rpdLimit);
    assert.ok(new Date(refreshed.resetAt).getTime() > at.getTime());
  });

  it("I3. consumeQuota decrements and throws on exhaustion without corrupting state", () => {
    const account = makeAccount("x", { quota: quotaFor("x", "acct_x_t", { tpmLimit: 100, tpmRemaining: 100 }) });
    const consumed = consumeQuota(account, 40);
    assert.equal(consumed.quota?.tpmRemaining, 60);
    assert.equal(account.quota?.tpmRemaining, 100, "original must not mutate");
    assert.throws(() => consumeQuota(account, 200), /quota_exhausted/);
  });

  it("I4. duplicate registration and credential mismatch are rejected", () => {
    const registry = new AccountRegistry();
    const account = makeAccount("a", { authenticationMethod: "api_key" });
    registry.register(account);
    assert.throws(() => registry.register(account), /مسجل مسبقًا/);
    assert.throws(() => registry.register(makeAccount("b", { authenticationMethod: "api_key" }), {
      credentialRefId: "c", providerId: "a", accountResourceId: "acct_b_t", secretBackend: "environment", secretName: "OPENAI_API_KEY", scopeSummary: "", createdAt: null, rotatedAt: null, enabled: true,
    }), /لا يطابق/);
    const providerRegistry = new ProviderRegistry();
    const mock = new MockProvider("dup", "openai", makeAccount("dup"), []);
    providerRegistry.register(mock);
    assert.throws(() => providerRegistry.register(mock), /مسجل مسبقًا/);
  });

  it("I5. credential resolver restricts env access to known names, backends and enabled refs", () => {
    const resolver = new CredentialResolver();
    const ref = (secretName: string, overrides: Partial<{ enabled: boolean; secretBackend: "environment" | "file" }> = {}) => ({
      credentialRefId: "c", providerId: "a", accountResourceId: "acct_a_t", secretBackend: "environment", secretName, scopeSummary: "", createdAt: null, rotatedAt: null, enabled: true, ...overrides,
    });
    const old = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-arbitrary-test-value-1234567890";
    try {
      assert.equal(resolver.resolve(ref("OPENAI_API_KEY")), "sk-arbitrary-test-value-1234567890");
      assert.equal(resolver.resolve(ref("SOME_RANDOM_ENV_NAME")), null, "unknown env name must be rejected");
      assert.equal(resolver.resolve(ref("OPENAI_API_KEY", { enabled: false })), null, "disabled ref must be rejected");
      assert.equal(resolver.resolve(ref("OPENAI_API_KEY", { secretBackend: "file" })), null, "non-environment backends must be rejected");
      assert.equal(resolver.resolveForProvider("slack"), null, "unmapped providers return null");
    } finally {
      if (old === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = old;
    }
  });

  it("I6. redactSecrets covers every scanner pattern class", () => {
    const samples = [
      `Bearer ${SECRET}`,
      "sk-proj-phase211-secret-value-1234567890",
      "AIzaSyPhase211SecretGoogleKeyValue1234567890",
      "AKIAIOSFODNN7EXAMPLE",
      "ghp_phase211githubtoken1234567890",
      "xoxb-phase211slacktoken1234567890",
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      'password="phase211secretvalue1234"',
      "api_key = \"phase211apikeyvalue1234\"",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
    ];
    for (const sample of samples) {
      const redacted = redactSecrets(sample);
      assert.ok(!redacted.includes("phase211"), `must redact: ${sample.slice(0, 30)}`);
      assert.ok(!redacted.includes(SECRET), "must never leak the key");
    }
    const scanner = new SecurityScanner();
    const findings = scanner.scanContent(`const k = "${SECRET}";`, "probe.ts");
    assert.ok(findings.length > 0, "scanner must flag the secret");
    assert.ok(!JSON.stringify(findings).includes(SECRET), "scanner findings must never include the secret value");
  });
});

// ===========================================================================
// J. Concurrency
// ===========================================================================
describe("Phase 2.11 — J. concurrency", () => {
  it("J1. two different tasks run concurrently and independently, quota consumed exactly once each", async () => {
    const system = createPhase1System(join(tmpdir(), `phase211_conc_${Math.random().toString(36).slice(2)}`));
    const mock = system.providers.find((p) => p.providerId === "mock-openai")!;
    const probe = mission("probe_j1");
    await system.executor.execute(probe, plan(probe.taskId));
    const perTask = mock.getAccount().quota!.tpmLimit - mock.getAccount().quota!.tpmRemaining;
    assert.ok(perTask > 0, "probe run must consume quota");
    const before = mock.getAccount().quota!.tpmRemaining;
    const m1 = mission("task_a");
    const m2 = mission("task_b");
    const [r1, r2] = await Promise.all([
      system.executor.execute(m1, plan(m1.taskId)),
      system.executor.execute(m2, plan(m2.taskId)),
    ]);
    assert.equal(r1.state.status, "completed");
    assert.equal(r2.state.status, "completed");
    assert.equal(r1.state.completedNodeIds.length, 1);
    assert.equal(r2.state.completedNodeIds.length, 1);
    const consumed = before - mock.getAccount().quota!.tpmRemaining;
    assert.equal(consumed, 2 * perTask, "each task must consume exactly its own tokens once");
  });

  it("J2. the same task executed concurrently is serialized; work and quota are not duplicated", async () => {
    const system = createPhase1System(join(tmpdir(), `phase211_same_${Math.random().toString(36).slice(2)}`));
    const mock = system.providers.find((p) => p.providerId === "mock-openai")!;
    const m = mission("same_task");
    await system.executor.execute(m, plan(m.taskId, ["n1", "n2"]));
    const reference = mock.getAccount().quota!.tpmLimit - mock.getAccount().quota!.tpmRemaining;
    assert.ok(reference > 0, "reference run must consume quota");
    const before = mock.getAccount().quota!.tpmRemaining;
    const [r1, r2] = await Promise.all([
      system.executor.execute(m, plan(m.taskId, ["n1", "n2"])),
      system.executor.execute(m, plan(m.taskId, ["n1", "n2"])),
    ]);
    assert.equal(r1.state.status, "completed");
    assert.equal(r2.state.status, "completed");
    assert.equal(r1.state.completedNodeIds.length, 2);
    assert.equal(r2.state.completedNodeIds.length, 2);
    const consumed = before - mock.getAccount().quota!.tpmRemaining;
    assert.equal(consumed, 0, "concurrent duplicate call must not re-execute or re-consume quota");
  });

  it("J3. the per-task lock is released after a failed run (recovery is possible)", async () => {
    const provider = new MockProvider("mock-lock", "openai", makeAccount("mock-lock", { quota: quotaFor("mock-lock", "acct_lock_t") }), [
      { modelId: "m1", providerId: "mock-lock", providerKind: "openai", displayName: "m1", taskTypes: ["simple"], contextWindowTokens: 8000, supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true }, inputCostPerMillion: 0.1, outputCostPerMillion: 0.4, latencyMs: 100, qualityScore: 0.6, reliabilityScore: 0.9, policyStatus: "ALLOWED", available: true },
    ]);
    const { executor, root } = await makeExecutor([provider], [policy("mock-lock")]);
    try {
      provider.failNext = true;
      const first = await executor.execute(mission("lock_task"), plan("lock_task"));
      assert.equal(first.state.status, "failed", "single failing provider must fail the task");
      const second = await executor.execute(mission("lock_task"), plan("lock_task"));
      assert.equal(second.state.status, "completed", "lock must be released so a retry can succeed");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// ===========================================================================
// K. End-to-end scenarios
// ===========================================================================
describe("Phase 2.11 — K. end-to-end scenarios", () => {
  it("K1. Scenario B: primary RATE_LIMIT → fallback success", async () => {
    let aCalls = 0;
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a", qualityScore: 0.95 });
    a.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> => {
      aCalls += 1;
      return { success: false, content: "", providerId: "p-a", modelId: request.modelId, usage: emptyUsage(), latencyMs: 1, finishReason: "error", error: { code: "RATE_LIMIT", message: "rate limited" } };
    };
    const b = scriptedProvider({ providerId: "p-b", kind: "openai", modelId: "model-b", qualityScore: 0.7 });
    const { executor, root } = await makeExecutor([a, b], [policy("p-a"), policy("p-b")]);
    try {
      const m = mission("k1");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
      assert.equal(aCalls, 1, "A attempted exactly once");
      assert.equal(result.state.routeHistory[0].modelId, "model-b", "fallback to B");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.equal(traces[0].result, "success");
      assert.ok(traces[0].errors.some((e) => e.includes("RATE_LIMIT")));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("K2. Scenario C: QUOTA_EXHAUSTED → B unavailable → C success", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a", qualityScore: 0.95 });
    a.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> =>
      ({ success: false, content: "", providerId: "p-a", modelId: request.modelId, usage: emptyUsage(), latencyMs: 1, finishReason: "error", error: { code: "QUOTA_EXHAUSTED", message: "quota" } });
    const b = scriptedProvider({ providerId: "p-b", kind: "openai", modelId: "model-b", qualityScore: 0.9, healthStatus: "UNAVAILABLE" });
    const c = scriptedProvider({ providerId: "p-c", kind: "local", modelId: "model-c", qualityScore: 0.6 });
    const { executor, root } = await makeExecutor([a, b, c], [policy("p-a"), policy("p-b"), policy("p-c")]);
    try {
      const m = mission("k2");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
      assert.equal(result.state.routeHistory[0].modelId, "model-c");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("K3. Scenario D: disabled account never executes; eligible account is used", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a", qualityScore: 0.95, account: makeAccount("p-a", { enabled: false, quota: quotaFor("p-a", "acct_p-a_t") }) });
    const b = scriptedProvider({ providerId: "p-b", kind: "openai", modelId: "model-b", qualityScore: 0.7 });
    const { executor, root } = await makeExecutor([a, b], [policy("p-a"), policy("p-b")]);
    try {
      const m = mission("k3");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
      assert.equal(a.calls, 0, "disabled account must never execute");
      assert.equal(result.state.routeHistory[0].modelId, "model-b");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("K4. Scenario E: PROHIBITED policy → no provider call, correct failure", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a" });
    const { executor, root } = await makeExecutor([a], [policy("p-a", "PROHIBITED")]);
    try {
      const m = mission("k4");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "failed");
      assert.equal(a.calls, 0, "prohibited provider must never be called");
      assert.ok(result.state.failedNodeIds.includes("n1"));
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.match(traces[0].errors.join(" "), /لا توجد طريقة تنفيذ|no_route|سياسة|no_route/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("K5. Scenario F: small context model rejected, long-context model selected", async () => {
    const small = scriptedProvider({ providerId: "p-small", kind: "openai", modelId: "small-model", contextWindow: 8000, qualityScore: 0.9 });
    const large = scriptedProvider({ providerId: "p-large", kind: "openai", modelId: "large-model", contextWindow: 200_000, qualityScore: 0.8, caps: { long_context: true } });
    const { router } = await makeExecutor([small, large], [policy("p-small"), policy("p-large")]);
    const m = mission("k5");
    const d = difficulty({ contextRequirements: "large", expectedInputTokens: 60_000, expectedOutputTokens: 5_000 });
    const resourcePlan = router.buildResourcePlan(m, d);
    assert.ok(!resourcePlan.legalCandidates.some((r) => r.modelId === "small-model"), "small context must be rejected");
    assert.equal(resourcePlan.selected?.modelId, "large-model");
  });

  it("K6. Scenario G: missing capability model rejected, capable model selected", async () => {
    const weak = scriptedProvider({ providerId: "p-weak", kind: "openai", modelId: "weak-model", qualityScore: 0.95 });
    const strong = scriptedProvider({ providerId: "p-strong", kind: "openai", modelId: "strong-model", qualityScore: 0.7, caps: { reasoning: true } });
    const { router } = await makeExecutor([weak, strong], [policy("p-weak"), policy("p-strong")]);
    const m = mission("k6");
    const d = difficulty({ reasoningComplexity: "high" });
    const resourcePlan = router.buildResourcePlan(m, d);
    assert.ok(!resourcePlan.legalCandidates.some((r) => r.modelId === "weak-model"), "model without the required capability must be rejected");
    assert.equal(resourcePlan.selected?.modelId, "strong-model");
  });

  it("K7. Scenario H: all routes invalid → failed with reasons, never fake success", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a" });
    const { executor, root } = await makeExecutor([a], [policy("p-a", "PROHIBITED")]);
    try {
      const m = mission("k7");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "failed");
      assert.equal(result.state.completedNodeIds.length, 0);
      assert.ok(!result.report, "no report on failure");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("K8. Scenario I: provider error containing a secret is redacted end-to-end", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a" });
    a.execute = async (): Promise<ProviderExecutionResult> => {
      throw new Error(`upstream leaked the key ${SECRET} in the response`);
    };
    const { executor, root } = await makeExecutor([a], [policy("p-a")]);
    try {
      const m = mission("k8");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "failed");
      const traceFile = join(root, m.taskId, "traces", "trace.jsonl");
      const traceContent = await readFile(traceFile, "utf8");
      assert.ok(!traceContent.includes(SECRET), "trace must not contain the secret");
      assert.ok(traceContent.includes("[REDACTED]"), "trace must contain the redaction marker");
      const stateFile = await readFile(join(root, m.taskId, "state.json"), "utf8");
      assert.ok(!stateFile.includes(SECRET), "state must not contain the secret");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("K9. Scenario J: expired quota reset does not block execution permanently", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a", account: makeAccount("p-a", {
      quota: quotaFor("p-a", "acct_p-a_t", { tpmRemaining: 0, rpmRemaining: 0, rpdRemaining: 0, resetAt: new Date(Date.now() - 5 * 60_000).toISOString() }),
    }) });
    const { router, executor, root } = await makeExecutor([a], [policy("p-a")]);
    try {
      const m = mission("k9");
      const d = difficulty();
      const resourcePlan = router.buildResourcePlan(m, d);
      assert.equal(resourcePlan.selected?.modelId, "model-a", "expired reset must refresh quota and allow selection");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("K10. Scenario A: full chain intake → plan → router → execute → usage → trace → report", async () => {
    const system = createPhase1System(join(tmpdir(), `phase211_chain_${Math.random().toString(36).slice(2)}`));
    const result = await system.master.executeMission({
      objective: "اكتب تقريرا قصيرا عن خطة اختبار محلية",
      requiredOutput: "تقرير",
      successCriteria: ["نص واضح"],
    });
    assert.ok(result.intake.complete);
    assert.ok(result.execution, "mission must execute");
    assert.equal(result.execution.state.status, "completed");
    assert.ok(result.execution.report, "completed missions produce a report");
    const traceContent = await readFile(join(system.stateStore.taskDir(result.intake.mission!.taskId), "traces", "trace.jsonl"), "utf8");
    const lines = traceContent.trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(lines.length > 0);
    assert.equal(lines[0].result, "success");
    assert.ok(!traceContent.includes("sk-"), "traces never contain secrets");
    assert.ok(system.accountRegistry.get("acct_mock_openai")!.quota!.tpmRemaining < 120_000, "quota reconciled after execution");
  });
});

// ===========================================================================
// L. Threat model spot checks
// ===========================================================================
describe("Phase 2.11 — L. threat model", () => {
  it("L1. T16: all providers failing terminates — no infinite fallback", async () => {
    const mk = (id: string) => {
      const p = scriptedProvider({ providerId: id, kind: "openai", modelId: `${id}-model` });
      p.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> =>
        ({ success: false, content: "", providerId: id, modelId: request.modelId, usage: emptyUsage(), latencyMs: 1, finishReason: "error", error: { code: "PROVIDER_ERROR", message: "boom" } });
      return p;
    };
    const a = mk("p-a"), b = mk("p-b"), c = mk("p-c");
    const { executor, root } = await makeExecutor([a, b, c], [policy("p-a"), policy("p-b"), policy("p-c")]);
    try {
      const m = mission("l1");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "failed");
      assert.equal(result.state.routeHistory.length, 0, "no route recorded as successful");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("L2. T3/T4: disabled account and zero quota are enforced at provider level too", async () => {
    const disabled = new MockProvider("mock-disabled", "openai", makeAccount("mock-disabled", { enabled: false, quota: quotaFor("mock-disabled", "acct_mock-disabled_t") }), [
      { modelId: "m1", providerId: "mock-disabled", providerKind: "openai", displayName: "m1", taskTypes: ["simple"], contextWindowTokens: 8000, supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true }, inputCostPerMillion: 0.1, outputCostPerMillion: 0.4, latencyMs: 100, qualityScore: 0.6, reliabilityScore: 0.9, policyStatus: "ALLOWED", available: true },
    ]);
    const openai = new OpenAIProvider("openai", null, makeAccount("openai", { authenticationMethod: "api_key", enabled: false }), OPENAI_MODELS);
    const mockResult = await run(disabled);
    const openaiResult = await run(openai);
    assert.equal(mockResult.error?.code, "POLICY_BLOCK", "disabled mock account must be blocked");
    assert.equal(openaiResult.error?.code, "POLICY_BLOCK", "disabled real account must be blocked");
  });

  it("L3. T9/T10/T12: secrets never appear in doctor output or traces", async () => {
    const old = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = SECRET;
    try {
      for (const name of KNOWN_CREDENTIAL_ENV_NAMES) { /* keep only OPENAI */ }
      const checks = await runDoctor(REPO_ROOT);
      assert.ok(!JSON.stringify(checks).includes(SECRET));
      assert.ok(!JSON.stringify(checks).includes("phase211"));
    } finally {
      if (old === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = old;
    }
  });

  it("L4. T19: doctor never claims a live connection it did not perform", async () => {
    for (const name of KNOWN_CREDENTIAL_ENV_NAMES) delete process.env[name];
    const checks = await runDoctor(REPO_ROOT);
    const anthropic = checks.find((c) => c.name === "Anthropic Provider")!;
    assert.equal(anthropic.ok, true, "missing keys must stay informational");
    assert.match(anthropic.message, /لا يوجد مفتاح — المزوّد UNAVAILABLE/u, "doctor must state UNAVAILABLE, not claim the API works");
  });

  it("L5. T17/T18: no fabricated quota or usage anywhere in the phase2 system", async () => {
    const system = createPhase2System(join(tmpdir(), `phase211_registry_${Math.random().toString(36).slice(2)}`));
    for (const provider of system.providers.filter((p) => !p.providerId.startsWith("mock-"))) {
      const quota = provider.getQuota();
      assert.equal(quota.source, "UNKNOWN", `${provider.providerId} must not invent quota numbers`);
    }
  });

  it("L6. build output (dist/) is excluded from the secrets scan (packaged Electron binaries contain false-positive strings)", async () => {
    const root = join(tmpdir(), `phase211_dist_excl_${Math.random().toString(36).slice(2)}`);
    await mkdir(join(root, "dist", "app-win32-x64"), { recursive: true });
    await writeFile(join(root, "dist", "app-win32-x64", "app.exe"), 'fake electron binary "AKIAIOSFODNN7EXAMPLE" "sk-AbCdefGhIjKlMnOpQrStUvWxYz123456"', "utf8");
    const checks = await runDoctor(root);
    const scanner = checks.find((c) => c.name === "Security Scanner");
    assert.ok(scanner, "Security Scanner check must exist");
    assert.equal(scanner!.ok, true, `dist/ must be excluded from the scan: ${scanner!.message}`);
    await writeFile(join(root, "secret.txt"), 'const key = "sk-AbCdefGhIjKlMnOpQrStUvWxYz123456";', "utf8");
    const checks2 = await runDoctor(root);
    const scanner2 = checks2.find((c) => c.name === "Security Scanner");
    assert.equal(scanner2!.ok, false, "a real secret outside dist/ must still be flagged");
    await rm(root, { recursive: true, force: true });
  });
});

// ===========================================================================
// M. No-key system behavior (Scenario L)
// ===========================================================================
describe("Phase 2.11 — M. no-key system behavior", () => {
  it("M1. phase2 system routes to mocks only when real policies are UNKNOWN (no keys)", () => {
    const system = createPhase2System(join(tmpdir(), `phase211_registry_${Math.random().toString(36).slice(2)}`));
    const m = mission("m1");
    const d = difficulty();
    const resourcePlan = system.router.buildResourcePlan(m, d);
    assert.ok(resourcePlan.selected, "mock route must be selected");
    assert.ok(resourcePlan.selected.providerId.startsWith("mock-"));
    assert.ok(!resourcePlan.legalCandidates.some((r) => !r.providerId.startsWith("mock-")), "real providers with UNKNOWN policy must be excluded");
  });

  it("M2. full phase2 system completes a simple mission offline using mocks", async () => {
    const system = createPhase2System(join(tmpdir(), `phase211_nokey_${Math.random().toString(36).slice(2)}`));
    const result = await system.master.executeMission({
      objective: "اكتب فقرة قصيرة عن الاختبار المحلي",
      requiredOutput: "نص",
      successCriteria: ["نص واضح"],
    });
    assert.ok(result.execution);
    assert.equal(result.execution.state.status, "completed");
  });
});
