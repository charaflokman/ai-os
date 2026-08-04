import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rm, writeFile, mkdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createPhase1System } from "../src/core/system.ts";
import { ModelRouter } from "../src/core/router.ts";
import { WorkflowExecutor } from "../src/core/executor.ts";
import { PolicyEngine } from "../src/core/policy.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { QuotaManager } from "../src/core/quotaManager.ts";
import { FileStateStore } from "../src/core/state.ts";
import { LocalTraceStore, redactSecrets } from "../src/core/tracing.ts";
import { MockProvider } from "../src/providers/mockProvider.ts";
import { createMockPolicies } from "../src/providers/mockCatalog.ts";
import { GeminiProvider } from "../src/providers/gemini/geminiProvider.ts";
import { CredentialResolver } from "../src/core/credentialResolver.ts";
import { consumeQuota, hasQuota } from "../src/core/quota.ts";
import type { AccountResource, ModelCatalogEntry, ProviderPolicy } from "../src/core/types.ts";
import type { CompletionRequest, ProviderErrorClass, ProviderExecutionResult } from "../src/providers/types.ts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = join(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "");
const RUN_SALT = Math.random().toString(36).slice(2, 8);

const OPENAI_KEY = "sk-test-abcdefghijklmnopqrstuvwxyz123456";
const ANTHROPIC_KEY = "sk-ant-api03-test1234567890abcdefghijklmnopqrstuv";
const GEMINI_KEY = "AIzaSyC0test1234567890abcdefghijklmnopqrstuvwx";
const AWS_KEY = "AKIAIOSFODNN7EXAMPLE";
const GITHUB_KEY = "ghp_123456789012345678901234";
const SLACK_KEY = "xoxb-123456789012-123456789012-abcdefghij";
const JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";

const ALL_SECRETS = [
  `OpenAI ${OPENAI_KEY}`,
  `Anthropic ${ANTHROPIC_KEY}`,
  `Gemini ${GEMINI_KEY}`,
  `AWS ${AWS_KEY}`,
  `GitHub ${GITHUB_KEY}`,
  `Slack ${SLACK_KEY}`,
  `JWT ${JWT}`,
  "Bearer 1234567890abcdefghijklmnopqrstuv",
  'password = "correct horse battery staple"',
];

function freshRoot(): string {
  return join(tmpdir(), `phase28b_${Math.random().toString(36).slice(2)}`);
}

async function cleanup(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

function mission(taskId: string, objective = "audit task"): import("../src/core/types.ts").MissionBrief {
  return {
    taskId: `${taskId}_${RUN_SALT}`,
    objective,
    successCriteria: ["ok"],
    context: "",
    requiredOutput: "text",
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

function singleNodePlan(taskId: string): import("../src/core/types.ts").WorkflowPlan {
  return {
    taskId,
    planId: `p_${taskId}`,
    nodes: [
      {
        nodeId: "n1",
        kind: "research",
        title: "single node",
        status: "pending",
        dependsOn: [],
        assignedTo: "agent",
        expectedTokens: 500,
        verification: [],
        requiresApproval: false,
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function quotaFor(accountResourceId: string, providerId: string, tpm = 100000): import("../src/core/types.ts").QuotaSnapshot {
  return {
    quotaSnapshotId: `q_${accountResourceId}`,
    providerId,
    accountResourceId,
    capturedAt: new Date().toISOString(),
    rpmLimit: 1000,
    tpmLimit: tpm,
    rpdLimit: 10000,
    rpmRemaining: 1000,
    tpmRemaining: tpm,
    rpdRemaining: 10000,
    creditsRemaining: null,
    resetAt: new Date(Date.now() + 3600000).toISOString(),
    source: "mock",
    confidence: "high",
  };
}

function singleModelProvider(providerId: string, kind: "openai" | "anthropic" | "google_gemini", modelId: string, qualityScore: number, overrides?: Partial<AccountResource>): MockProvider {
  const account: AccountResource = {
    accountResourceId: `acct_${providerId}`,
    providerId,
    accountIdentifier: providerId,
    authenticationMethod: "mock",
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: [modelId],
    quota: quotaFor(`acct_${providerId}`, providerId),
    lastPolicyVerification: null,
    ...overrides,
  };
  const models: ModelCatalogEntry[] = [
    {
      modelId,
      providerId,
      providerKind: kind,
      displayName: modelId,
      taskTypes: ["simple", "summary"],
      contextWindowTokens: 32000,
      supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true },
      inputCostPerMillion: 0.1,
      outputCostPerMillion: 0.4,
      latencyMs: 100,
      qualityScore,
      reliabilityScore: 0.9,
      policyStatus: "ALLOWED",
      available: true,
    },
  ];
  return new MockProvider(providerId, kind, account, models);
}

function allowedPolicy(providerId: string): ProviderPolicy {
  return {
    providerId,
    policyStatus: "ALLOWED",
    multipleAccounts: "ALLOWED",
    freeQuotaAccumulation: "PROHIBITED",
    apiAutomation: "ALLOWED",
    browserAutomation: "ALLOWED",
    accountSwitching: "ALLOWED",
    apiKeyUsage: "ALLOWED",
    freeTierRestrictions: "Test only.",
    policyUrls: [],
    evidenceSummary: "Test policy.",
    lastCheckedAt: "2026-07-30",
    reviewRequiredBeforeUse: false,
  };
}

class FlakyProvider extends MockProvider {
  public calls = 0;
  private readonly failTimes: number;
  private readonly errorCode: ProviderErrorClass;
  private readonly errorMessage: string;
  constructor(
    providerId: string,
    kind: "openai" | "anthropic" | "google_gemini",
    account: AccountResource,
    models: ModelCatalogEntry[],
    failTimes: number,
    errorCode: ProviderErrorClass = "TIMEOUT",
    errorMessage: string = "provider_timeout"
  ) {
    super(providerId, kind, account, models);
    this.failTimes = failTimes;
    this.errorCode = errorCode;
    this.errorMessage = errorMessage;
  }

  override execute(request: CompletionRequest): ProviderExecutionResult {
    this.calls += 1;
    if (this.calls <= this.failTimes) {
      return {
        success: false,
        content: "",
        providerId: this.providerId,
        modelId: request.modelId,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp: new Date().toISOString(), source: "ESTIMATED" },
        latencyMs: 0,
        finishReason: "error",
        error: { code: this.errorCode, message: this.errorMessage },
      };
    }
    return super.execute(request);
  }
}

// ===========================================================================
// Secret redaction (fix: missing high-severity patterns)
// ===========================================================================
describe("Phase 2.8B — Secret Redaction", () => {
  it("R1. redactSecrets covers all high-severity secret types", () => {
    for (const sample of ALL_SECRETS) {
      const redacted = redactSecrets(`error occurred: ${sample}`);
      assert.ok(!redacted.includes(sample), `not redacted: ${sample}`);
      assert.match(redacted, /\[REDACTED\]/u);
    }
  });

  it("R2. provider error containing every secret type stays out of state and traces", async (t) => {
    const sys = createPhase1System(freshRoot());
    const root = freshRoot();
    t.after(() => cleanup(root));

    const base = sys.providers.find((p) => p.providerId === "mock-openai")!;
    const leaky = new FlakyProvider(base.providerId, "openai", base.getAccount(), base.listModels(), Number.MAX_SAFE_INTEGER, "PROVIDER_ERROR", `upstream ${ALL_SECRETS.join(" | ")}`);
    const router = new ModelRouter([leaky], new PolicyEngine(createMockPolicies()));
    const traceStore = new LocalTraceStore(root);
    const executor = new WorkflowExecutor([leaky], router, new FileStateStore(root), traceStore);

    const m = mission("t_28b_leak");
    const plan = sys.orchestrator.createPlan(m, sys.difficulty.assess(m));
    const result = await executor.execute(m, plan);

    assert.equal(result.state.status, "failed");
    const serialized = JSON.stringify(result.state);
    for (const secret of ALL_SECRETS) {
      assert.ok(!serialized.includes(secret), `state leaked: ${secret}`);
    }
    const traces = await traceStore.read(m.taskId);
    const traceJson = JSON.stringify(traces);
    for (const secret of ALL_SECRETS) {
      assert.ok(!traceJson.includes(secret), `trace leaked: ${secret}`);
    }
  });

  it("R3. Gemini execute redacts raw.error.message too", async () => {
    const provider = new GeminiProvider("gemini-test", GEMINI_KEY, {
      accountResourceId: "acct_gemini_test",
      providerId: "gemini-test",
      accountIdentifier: "gemini-test",
      authenticationMethod: "api_key",
      policyStatus: "UNKNOWN",
      enabled: true,
      availableModels: ["gemini-2.5-flash"],
      quota: null,
      lastPolicyVerification: null,
    }, ["gemini-2.5-flash"]);
    const boom = Object.assign(new Error(`quota exceeded ${AWS_KEY}`), { status: 429 });
    (provider as unknown as { client: unknown }).client = {
      models: {
        async countTokens() {
          return { totalTokens: 1 };
        },
        async generateContent() {
          throw boom;
        },
      },
    };

    const result = await provider.execute({ taskId: "t", nodeId: "n", modelId: "gemini-2.5-flash", inputTokens: 1, outputTokens: 1, prompt: "hi" });
    const serialized = JSON.stringify(result);
    assert.equal(result.success, false);
    assert.ok(!serialized.includes(AWS_KEY));
    assert.ok(!JSON.stringify(result.error?.raw).includes(AWS_KEY));
  });
});

// ===========================================================================
// False success audit
// ===========================================================================
describe("Phase 2.8B — False Success Audit", () => {
  it("F1. success:true + finishReason:error + empty content is NOT success", async () => {
    const sys = createPhase1System(freshRoot());
    const base = sys.providers.find((p) => p.providerId === "mock-openai")!;
    const bad = new FlakyProvider(base.providerId, "openai", base.getAccount(), base.listModels(), 0, "TIMEOUT", "unused");
    bad.execute = () => ({
      success: true, content: "", providerId: bad.providerId, modelId: "mock-openai-cheap",
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, timestamp: new Date().toISOString(), source: "ESTIMATED" },
      latencyMs: 1, finishReason: "error",
    });
    const router = new ModelRouter([bad], new PolicyEngine(createMockPolicies()));
    const root = freshRoot();
    const executor = new WorkflowExecutor([bad], router, new FileStateStore(root), new LocalTraceStore(root));
    const m = mission("t_28b_fr");
    const result = await executor.execute(m, singleNodePlan(m.taskId));

    assert.equal(result.state.status, "failed");
    assert.equal(result.state.routeHistory.length, 0);
    await cleanup(root);
  });

  it("F2. success:true + empty content + finishReason:stop is NOT success", async () => {
    const sys = createPhase1System(freshRoot());
    const base = sys.providers.find((p) => p.providerId === "mock-openai")!;
    const bad = new FlakyProvider(base.providerId, "openai", base.getAccount(), base.listModels(), 0, "TIMEOUT", "unused");
    bad.execute = () => ({
      success: true, content: "", providerId: bad.providerId, modelId: "mock-openai-cheap",
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, timestamp: new Date().toISOString(), source: "ESTIMATED" },
      latencyMs: 1, finishReason: "stop",
    });
    const router = new ModelRouter([bad], new PolicyEngine(createMockPolicies()));
    const root = freshRoot();
    const executor = new WorkflowExecutor([bad], router, new FileStateStore(root), new LocalTraceStore(root));
    const m = mission("t_28b_empty");
    const result = await executor.execute(m, singleNodePlan(m.taskId));

    assert.equal(result.state.status, "failed");
    assert.equal(result.state.routeHistory.length, 0);
    await cleanup(root);
  });

  it("F3. empty plan is never reported as completed", async () => {
    const sys = createPhase1System(freshRoot());
    const m = mission("t_28b_plan");
    const emptyPlan = { taskId: m.taskId, planId: "p", nodes: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const result = await sys.executor.execute(m, emptyPlan);
    assert.equal(result.state.status, "failed");
    assert.equal(result.interrupted, false);
  });

  it("F4. usage where totalTokens < inputTokens is treated as malformed", async () => {
    const sys = createPhase1System(freshRoot());
    const base = sys.providers.find((p) => p.providerId === "mock-openai")!;
    const bad = new FlakyProvider(base.providerId, "openai", base.getAccount(), base.listModels(), 0, "TIMEOUT", "unused");
    bad.execute = () => ({
      success: true, content: "ok", providerId: bad.providerId, modelId: "mock-openai-cheap",
      usage: { inputTokens: 100, outputTokens: 20, totalTokens: 5, timestamp: new Date().toISOString(), source: "ESTIMATED" },
      latencyMs: 1, finishReason: "stop",
    });
    const router = new ModelRouter([bad], new PolicyEngine(createMockPolicies()));
    const root = freshRoot();
    const executor = new WorkflowExecutor([bad], router, new FileStateStore(root), new LocalTraceStore(root));
    const m = mission("t_28b_usage");
    const result = await executor.execute(m, singleNodePlan(m.taskId));

    assert.equal(result.state.status, "failed");
    await cleanup(root);
  });
});

// ===========================================================================
// Quota audit
// ===========================================================================
describe("Phase 2.8B — Quota Audit", () => {
  it("Q1. credits-exhausted account is NOT routable", () => {
    const sys = createPhase1System(freshRoot());
    const provider = singleModelProvider("mock-openai", "openai", "mock-openai-cheap", 0.62, {
      quota: { ...quotaFor("acct_cred", "mock-openai"), creditsRemaining: 0 },
    });
    assert.equal(hasQuota(provider.getAccount(), 500), false);

    const router = new ModelRouter([provider], new PolicyEngine(createMockPolicies()));
    const plan = router.buildResourcePlan(mission("t_28b_cred"), { reasoningComplexity: "low", codingComplexity: "low", researchComplexity: "low", contextRequirements: "small", toolComplexity: "none", uncertainty: "low", risk: "low", expectedInputTokens: 300, expectedOutputTokens: 200, expectedToolCalls: 0 });
    assert.equal(plan.selected, null);
  });

  it("Q2. null credits (mock accounts) still route normally", () => {
    const provider = singleModelProvider("mock-openai", "openai", "mock-openai-cheap", 0.62);
    assert.equal(hasQuota(provider.getAccount(), 500), true);
  });

  it("Q3. post-execution bookkeeping failure never turns success into failure", async () => {
    const base = singleModelProvider("mock-openai", "openai", "mock-openai-cheap", 0.62, {
      authenticationMethod: "api_key",
      quota: { ...quotaFor("acct_huge", "mock-openai", 100) },
    });
    const provider = new FlakyProvider("mock-openai", "openai", base.getAccount(), base.listModels(), 0, "TIMEOUT", "unused");
    provider.execute = () => ({
      success: true, content: "ok", providerId: provider.providerId, modelId: "mock-openai-cheap",
      usage: { inputTokens: 50000, outputTokens: 50000, totalTokens: 100000, timestamp: new Date().toISOString(), source: "PROVIDER_REPORTED" },
      latencyMs: 1, finishReason: "stop",
    });

    const accountRegistry = new AccountRegistry();
    accountRegistry.register(provider.getAccount());
    const router = new ModelRouter([provider], new PolicyEngine([allowedPolicy("mock-openai")]), { accountRegistry });
    const quotaManager = new QuotaManager();
    const root = freshRoot();
    const executor = new WorkflowExecutor([provider], router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, quotaManager);
    const m = mission("t_28b_bookkeeping");
    const result = await executor.execute(m, singleNodePlan(m.taskId));

    assert.equal(result.state.status, "completed");
    assert.equal(result.state.routeHistory.length, 1);
    await cleanup(root);
  });

  it("Q4. consumeQuota never produces negative remaining", () => {
    const sys = createPhase1System(freshRoot());
    const account = sys.providers[0].getAccount();
    const remaining = account.quota!.tpmRemaining;
    assert.throws(() => {
      consumeQuota(account, remaining + 1);
    }, /quota_exhausted/);
    assert.equal(account.quota!.tpmRemaining, remaining);
  });
});

// ===========================================================================
// Fallback audit
// ===========================================================================
describe("Phase 2.8B — Fallback Audit", () => {
  it("FB1. A fails, B fails, C succeeds — exactly three attempts, no loop", async () => {
    const a = new FlakyProvider("mock-openai", "openai", singleModelProvider("mock-openai", "openai", "mock-openai-cheap", 0.62).getAccount(), singleModelProvider("mock-openai", "openai", "mock-openai-cheap", 0.62).listModels(), 1);
    const b = new FlakyProvider("mock-anthropic", "anthropic", singleModelProvider("mock-anthropic", "anthropic", "mock-anthropic-strong", 0.9).getAccount(), singleModelProvider("mock-anthropic", "anthropic", "mock-anthropic-strong", 0.9).listModels(), 1);
    const c = new FlakyProvider("mock-openrouter", "google_gemini", singleModelProvider("mock-openrouter", "google_gemini", "mock-openrouter-cheap", 0.6).getAccount(), singleModelProvider("mock-openrouter", "google_gemini", "mock-openrouter-cheap", 0.6).listModels(), 0);

    const router = new ModelRouter([a, b, c], new PolicyEngine(createMockPolicies()));
    const root = freshRoot();
    const executor = new WorkflowExecutor([a, b, c], router, new FileStateStore(root), new LocalTraceStore(root));
    const m = mission("t_28b_fb");
    const result = await executor.execute(m, singleNodePlan(m.taskId));

    assert.equal(result.state.status, "completed");
    assert.equal(result.state.routeHistory.length, 1);
    assert.equal(a.calls, 1);
    assert.equal(b.calls, 1);
    assert.equal(c.calls, 1);
    await cleanup(root);
  });

  it("FB2. fallback never touches a PROHIBITED provider", async () => {
    const good = new FlakyProvider("mock-openai", "openai", singleModelProvider("mock-openai", "openai", "mock-openai-cheap", 0.62).getAccount(), singleModelProvider("mock-openai", "openai", "mock-openai-cheap", 0.62).listModels(), Number.MAX_SAFE_INTEGER);
    const prohibited = new FlakyProvider("mock-prohibited", "openai", singleModelProvider("mock-prohibited", "openai", "mock-prohibited-model", 1, { policyStatus: "PROHIBITED" }).getAccount(), singleModelProvider("mock-prohibited", "openai", "mock-prohibited-model", 1).listModels(), 0);

    const router = new ModelRouter([good, prohibited], new PolicyEngine(createMockPolicies()));
    const root = freshRoot();
    const executor = new WorkflowExecutor([good, prohibited], router, new FileStateStore(root), new LocalTraceStore(root));
    const m = mission("t_28b_prohibited");
    const result = await executor.execute(m, singleNodePlan(m.taskId));

    assert.equal(result.state.status, "failed");
    assert.equal(prohibited.calls, 0);
    await cleanup(root);
  });

  it("FB3. fallback never uses an exhausted-quota route", async () => {
    const exhausted = singleModelProvider("mock-openai", "openai", "mock-openai-cheap", 0.62);
    exhausted.setAccount({ ...exhausted.getAccount(), quota: { ...quotaFor("acct_ex", "mock-openai", 10), tpmRemaining: 0 } });
    const fallback = new FlakyProvider("mock-anthropic", "anthropic", singleModelProvider("mock-anthropic", "anthropic", "mock-anthropic-strong", 0.9).getAccount(), singleModelProvider("mock-anthropic", "anthropic", "mock-anthropic-strong", 0.9).listModels(), 0);
    const router = new ModelRouter([exhausted, fallback], new PolicyEngine(createMockPolicies()));
    const plan = router.buildResourcePlan(mission("t_28b_fbq"), { reasoningComplexity: "low", codingComplexity: "low", researchComplexity: "low", contextRequirements: "small", toolComplexity: "none", uncertainty: "low", risk: "low", expectedInputTokens: 500, expectedOutputTokens: 300, expectedToolCalls: 0 });
    assert.ok(plan.selected);
    assert.equal(plan.selected.providerId, "mock-anthropic");
  });
});

// ===========================================================================
// Credential security
// ===========================================================================
describe("Phase 2.8B — Credential Security", () => {
  it("C1. mismatched credential accountResourceId is rejected", () => {
    const registry = new AccountRegistry();
    const account = singleModelProvider("gemini", "google_gemini", "g1", 0.9).getAccount();
    assert.throws(() => {
      registry.register(account, {
        credentialRefId: "c1",
        providerId: account.providerId,
        accountResourceId: "acct_other",
        secretBackend: "environment",
        secretName: "GEMINI_API_KEY",
        scopeSummary: "x",
        createdAt: null,
        rotatedAt: null,
        enabled: true,
      });
    }, /لا يطابق/);
  });

  it("C2. unknown env names and non-environment backends never resolve", () => {
    const resolver = new CredentialResolver();
    const base = { credentialRefId: "c", providerId: "gemini", accountResourceId: "a", scopeSummary: "x", createdAt: null, rotatedAt: null };
    assert.equal(resolver.resolve({ ...base, secretBackend: "environment", secretName: "TOTALLY_UNKNOWN_ENV", enabled: true }), null);
    assert.equal(resolver.resolve({ ...base, secretBackend: "file", secretName: "GEMINI_API_KEY", enabled: true }), null);
    assert.equal(resolver.resolve({ ...base, secretBackend: "environment", secretName: "GEMINI_API_KEY", enabled: false }), null);
  });

  it("C3. disabled account does not resolve its credential", () => {
    const old = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = GEMINI_KEY;
    try {
      const registry = new AccountRegistry();
      const account = singleModelProvider("gemini", "google_gemini", "g1", 0.9).getAccount();
      registry.register(account, {
        credentialRefId: "c",
        providerId: account.providerId,
        accountResourceId: account.accountResourceId,
        secretBackend: "environment",
        secretName: "GEMINI_API_KEY",
        scopeSummary: "x",
        createdAt: null,
        rotatedAt: null,
        enabled: true,
      });
      assert.equal(registry.resolveCredential(account.accountResourceId), GEMINI_KEY);
      assert.equal(registry.hasCredential(account.accountResourceId), true);
      registry.disable(account.accountResourceId);
      assert.equal(registry.resolveCredential(account.accountResourceId), null);
      assert.equal(registry.hasCredential(account.accountResourceId), false);
    } finally {
      if (old === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = old;
    }
  });
});

// ===========================================================================
// State integrity
// ===========================================================================
describe("Phase 2.8B — State Integrity", () => {
  it("S1. truncated JSON state is rejected as corrupted", async (t) => {
    const root = freshRoot();
    t.after(() => cleanup(root));
    const store = new FileStateStore(root);
    const taskId = `t_28b_trunc_${RUN_SALT}`;
    await store.ensureTaskWorkspace(taskId);
    await writeFile(join(root, taskId, "state.json"), `{"taskId":"${taskId}","completedNodeIds":[`, "utf8");
    await assert.rejects(() => store.loadState(taskId), /corrupted_json_file/);
  });

  it("S2. empty state file is rejected as corrupted", async (t) => {
    const root = freshRoot();
    t.after(() => cleanup(root));
    const store = new FileStateStore(root);
    const taskId = `t_28b_empty_${RUN_SALT}`;
    await store.ensureTaskWorkspace(taskId);
    await writeFile(join(root, taskId, "state.json"), "", "utf8");
    await assert.rejects(() => store.loadState(taskId), /corrupted_json_file/);
  });

  it("S3. stale .tmp files never corrupt the committed state", async (t) => {
    const root = freshRoot();
    t.after(() => cleanup(root));
    const store = new FileStateStore(root);
    const taskId = `t_28b_tmp_${RUN_SALT}`;
    await store.ensureTaskWorkspace(taskId);
    const state = { taskId, status: "completed", currentNodeId: null, completedNodeIds: ["n1"], failedNodeIds: [], approvals: [], routeHistory: [], updatedAt: new Date().toISOString() };
    await store.saveState(state as never);
    await writeFile(join(root, taskId, "state.json.1.abc.tmp"), `{"taskId":"${taskId}","status":"broken`, "utf8");
    const loaded = await store.loadState(taskId);
    assert.equal(loaded.status, "completed");
  });

  it("S4. sequential saves overwrite atomically (last write wins whole-file)", async (t) => {
    const root = freshRoot();
    t.after(() => cleanup(root));
    const store = new FileStateStore(root);
    const taskId = `t_28b_ow_${RUN_SALT}`;
    const a = { taskId, status: "running", currentNodeId: "n1", completedNodeIds: ["n1"], failedNodeIds: [], approvals: [], routeHistory: [], updatedAt: new Date().toISOString() };
    const b = { taskId, status: "completed", currentNodeId: null, completedNodeIds: ["n1", "n2"], failedNodeIds: [], approvals: [], routeHistory: [], updatedAt: new Date().toISOString() };
    await store.saveState(a as never);
    await store.saveState(b as never);
    const loaded = await store.loadState(taskId);
    assert.equal(loaded.status, "completed");
    assert.deepEqual(loaded.completedNodeIds, ["n1", "n2"]);
  });

  it("S5. missing state reports exists=false", async (t) => {
    const root = freshRoot();
    t.after(() => cleanup(root));
    const store = new FileStateStore(root);
    assert.equal(await store.exists(`t_28b_missing_${RUN_SALT}`), false);
  });
});

// ===========================================================================
// Concurrency
// ===========================================================================
describe("Phase 2.8B — Concurrency", () => {
  it("CC1. 10 concurrent tasks share one account without double consumption or corruption", async () => {
    const system = createPhase1System(freshRoot());
    const openai = system.providers.find((p) => p.providerId === "mock-openai")!;
    const before = openai.getAccount().quota!.tpmRemaining;
    const missions = Array.from({ length: 10 }, (_, i) => {
      const m = mission(`t_28b_cc_${i}`, `audit concurrent task number ${i + 1}`);
      const plan = system.orchestrator.createPlan(m, system.difficulty.assess(m));
      return { m, plan };
    });
    const results = await Promise.all(missions.map(({ m, plan }) => system.executor.execute(m, plan)));
    for (const r of results) assert.equal(r.state.status, "completed");
    const after = openai.getAccount().quota!.tpmRemaining;
    const registryAfter = system.accountRegistry.get("acct_mock_openai")!.quota!.tpmRemaining;
    assert.ok(after < before);
    assert.equal(after, registryAfter);
  });

  it("CC2. concurrent consumption equals sequential consumption (no double counting)", async () => {
    const sysA = createPhase1System(freshRoot());
    const m1 = mission("t_28b_seq_a", "audit sequential task alpha");
    const m2 = mission("t_28b_seq_b", "audit sequential task beta");
    const p1 = sysA.orchestrator.createPlan(m1, sysA.difficulty.assess(m1));
    const p2 = sysA.orchestrator.createPlan(m2, sysA.difficulty.assess(m2));
    const beforeA = sysA.providers.find((p) => p.providerId === "mock-openai")!.getAccount().quota!.tpmRemaining;
    await Promise.all([
      sysA.executor.execute(m1, p1),
      sysA.executor.execute(m2, p2),
    ]);
    const afterA = sysA.providers.find((p) => p.providerId === "mock-openai")!.getAccount().quota!.tpmRemaining;

    const sysB = createPhase1System(freshRoot());
    const n1 = mission("t_28b_seq_c", "audit sequential task alpha");
    const n2 = mission("t_28b_seq_d", "audit sequential task beta");
    const q1 = sysB.orchestrator.createPlan(n1, sysB.difficulty.assess(n1));
    const q2 = sysB.orchestrator.createPlan(n2, sysB.difficulty.assess(n2));
    const beforeB = sysB.providers.find((p) => p.providerId === "mock-openai")!.getAccount().quota!.tpmRemaining;
    await sysB.executor.execute(n1, q1);
    await sysB.executor.execute(n2, q2);
    const afterB = sysB.providers.find((p) => p.providerId === "mock-openai")!.getAccount().quota!.tpmRemaining;

    assert.equal(beforeA - afterA, beforeB - afterB);
  });
});

// ===========================================================================
// MockProvider seams
// ===========================================================================
describe("Phase 2.8B — MockProvider Seams", () => {
  it("M1. nextRateLimitHeaders surfaced once on the next successful execute only", () => {
    const provider = singleModelProvider("mock-openai", "openai", "mock-openai-cheap", 0.62);
    provider.nextRateLimitHeaders = { "x-ratelimit-remaining-requests": "5" };
    const first = provider.execute({ taskId: "t", nodeId: "n", modelId: "mock-openai-cheap", inputTokens: 10, outputTokens: 5 });
    assert.deepEqual(first.metadata?.rateLimitHeaders, { "x-ratelimit-remaining-requests": "5" });
    const second = provider.execute({ taskId: "t", nodeId: "n", modelId: "mock-openai-cheap", inputTokens: 10, outputTokens: 5 });
    assert.ok(!second.metadata?.rateLimitHeaders);
  });

  it("M2. failNext/timeoutNext/malformedNext are one-shot", () => {
    const provider = singleModelProvider("mock-openai", "openai", "mock-openai-cheap", 0.62);
    provider.failNext = true;
    assert.equal(provider.execute({ taskId: "t", nodeId: "n", modelId: "mock-openai-cheap", inputTokens: 10, outputTokens: 5 }).success, false);
    assert.equal(provider.execute({ taskId: "t", nodeId: "n", modelId: "mock-openai-cheap", inputTokens: 10, outputTokens: 5 }).success, true);
  });
});

// ===========================================================================
// CLI
// ===========================================================================
describe("Phase 2.8B — CLI", () => {
  // Phase 8 — F10: CLI runs from a throwaway cwd so repo workspace stays pristine.
  const cliRoot = join(tmpdir(), `phase28b_cli_${RUN_SALT}_${Math.random().toString(36).slice(2)}`);
  it("CLI1. empty task objective exits nonzero", async () => {
    await mkdir(cliRoot, { recursive: true });
    try {
      await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), "task", ""], { cwd: cliRoot });
      assert.fail("expected nonzero exit");
    } catch (err) {
      assert.equal((err as { code?: number }).code, 1);
    }
  });

  it("CLI2. blocked high-risk task exits nonzero (no false success)", async () => {
    await mkdir(cliRoot, { recursive: true });
    try {
      await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), "task", "delete the production database backup file"], { cwd: cliRoot });
      assert.fail("expected nonzero exit");
    } catch (err) {
      assert.equal((err as { code?: number }).code, 1);
    }
  });

  it("CLI3. doctor never prints the API key value", async (t) => {
    const fixtureRoot = join(tmpdir(), `aios_doctor_${RUN_SALT}_${Math.random().toString(36).slice(2)}`);
    await mkdir(join(fixtureRoot, "src", "cli"), { recursive: true });
    await mkdir(join(fixtureRoot, "private"), { recursive: true });
    await mkdir(join(fixtureRoot, "workspace"), { recursive: true });
    t.after(() => rm(fixtureRoot, { recursive: true, force: true }));
    await writeFile(join(fixtureRoot, "package.json"), "{}\n", "utf8");
    await writeFile(join(fixtureRoot, "src", "cli", "index.ts"), "", "utf8");
    await writeFile(join(fixtureRoot, ".env.example"), "", "utf8");
    await writeFile(join(fixtureRoot, ".gitignore"), ".env\nprivate/\nworkspace/\n", "utf8");
    await writeFile(join(fixtureRoot, "private", "accounts.local.json"), `${JSON.stringify({ accounts: [] }, null, 2)}\n`, "utf8");
    const old = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = GEMINI_KEY;
    try {
      const { stdout } = await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), "doctor"], { cwd: fixtureRoot });
      assert.ok(!stdout.includes(GEMINI_KEY));
      assert.match(stdout, /غير مطبوعة/u);
    } finally {
      if (old === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = old;
    }
  });
});
