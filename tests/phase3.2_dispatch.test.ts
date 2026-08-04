import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { createPhase1System } from "../src/core/system.ts";
import { ModelRouter } from "../src/core/router.ts";
import { WorkflowExecutor } from "../src/core/executor.ts";
import { PolicyEngine } from "../src/core/policy.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { QuotaManager } from "../src/core/quotaManager.ts";
import { FileStateStore } from "../src/core/state.ts";
import { LocalTraceStore } from "../src/core/tracing.ts";
import { nowIso } from "../src/core/ids.ts";
import { dispatchLabel, allocateDeferredBudget } from "../src/core/dispatch.ts";
import { evaluateNode, MIN_OUTPUT_CHARS } from "../src/core/evaluator.ts";
import { FailureLedger, recoveryBudget, MAX_RECOVERY_ATTEMPTS } from "../src/core/failureRecord.ts";
import { MockProvider } from "../src/providers/mockProvider.ts";
import { TaskDifficultyAgent } from "../src/core/difficulty.ts";
import type { AccountResource, MissionBrief, ProviderPolicy, QuotaSnapshot, WorkflowNode, WorkflowPlan } from "../src/core/types.ts";
import type { CapabilityMap, CompletionRequest, MockCompletionResult, ProviderAdapter, ProviderErrorClass, ProviderExecutionResult, ProviderHealth, Quota, Usage } from "../src/providers/types.ts";
import { defaultCapabilities } from "../src/providers/types.ts";

const SECRET = "sk-ant-api03-phase32-leak-1234567890abcdef";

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

function mission(taskId: string, overrides?: Partial<MissionBrief>): MissionBrief {
  return {
    taskId,
    objective: "اكتب تقريرا قصيرا عن خطة محلية شاملة يغطي النتائج والتوصيات",
    successCriteria: ["توصيات"],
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
      kind: nodeId.startsWith("fix") ? "coding" : "research",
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

function emptyUsage(): Usage {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp: nowIso(), source: "ESTIMATED" };
}

interface ScriptedProviderOptions {
  providerId: string;
  kind: "openai" | "anthropic" | "google_gemini" | "openrouter" | "local" | "future";
  modelId: string;
  account?: AccountResource;
  onExecute?: (request: CompletionRequest, call: number) => ProviderExecutionResult | Promise<ProviderExecutionResult>;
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
    taskTypes: ["simple", "summary", "research"],
    contextWindowTokens: 32_000,
    supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true },
    inputCostPerMillion: 0.5,
    outputCostPerMillion: 1.5,
    latencyMs: 200,
    qualityScore: 0.8,
    reliabilityScore: 0.9,
    policyStatus: "ALLOWED",
    available: true,
  };
  const caps: CapabilityMap = { ...defaultCapabilities() };
  return {
    providerId: options.providerId,
    providerKind: options.kind,
    get calls() { return calls; },
    listModels() { return [{ ...model }]; },
    getAccount() { return { ...account, quota: account.quota ? { ...account.quota } : null, availableModels: [...account.availableModels] }; },
    getCapabilities() { return { ...caps }; },
    estimateTokens(text: string) { return text ? Math.max(1, Math.ceil(text.length / 3.5)) : 0; },
    getQuota(): Quota {
      if (!account.quota) return { unit: "tokens", source: "UNKNOWN", confidence: "unknown", observedAt: nowIso() };
      return { remaining: account.quota.tpmRemaining, limit: account.quota.tpmLimit, unit: "tokens", source: "ESTIMATED", confidence: "high", observedAt: nowIso() };
    },
    healthCheck(): ProviderHealth {
      return { status: "AVAILABLE", latencyMs: 10, checkedAt: nowIso() };
    },
    async execute(request: CompletionRequest): Promise<ProviderExecutionResult> {
      calls += 1;
      if (options.onExecute) return options.onExecute(request, calls);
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
  ledger: FailureLedger;
  root: string;
}> {
  const root = join(tmpdir(), `phase32_${Math.random().toString(36).slice(2)}`);
  await mkdir(root, { recursive: true });
  const accountRegistry = registryFor(providers);
  const quotaManager = new QuotaManager();
  const router = new ModelRouter(providers, new PolicyEngine(policies), { accountRegistry });
  const ledger = new FailureLedger(root);
  const executor = new WorkflowExecutor(providers, router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, quotaManager, ledger);
  return { executor, ledger, root };
}

async function clean(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

function node(overrides: Partial<WorkflowNode> = {}): WorkflowNode {
  return {
    nodeId: "n1",
    kind: "research",
    title: "n1",
    status: "pending",
    dependsOn: [],
    assignedTo: "executive",
    expectedTokens: 50,
    verification: [],
    requiresApproval: false,
    ...overrides,
  };
}

// ===========================================================================
// A. Node dispatch — labels and deferred budget
// ===========================================================================
describe("Phase 3.2 — A. node dispatch", () => {
  it("A1. every node kind maps to a stable dispatch label", () => {
    assert.equal(dispatchLabel(node({ nodeId: "plan_1", kind: "planning" })), "plan:structure");
    assert.equal(dispatchLabel(node({ nodeId: "research_1", kind: "research" })), "research:internal");
    assert.equal(dispatchLabel(node({ nodeId: "research_web", kind: "research" })), "research:web");
    assert.equal(dispatchLabel(node({ nodeId: "code_1", kind: "coding" })), "coding:implementation");
    assert.equal(dispatchLabel(node({ nodeId: "fix_1", kind: "coding" })), "coding:fix");
    assert.equal(dispatchLabel(node({ nodeId: "test_1", kind: "testing" })), "testing:unit");
    assert.equal(dispatchLabel(node({ nodeId: "test_integration", kind: "testing" })), "testing:integration");
    assert.equal(dispatchLabel(node({ nodeId: "report_1", kind: "writing" })), "writing:report");
    assert.equal(dispatchLabel(node({ nodeId: "summary", kind: "writing" })), "writing:summary");
    assert.equal(dispatchLabel(node({ nodeId: "approve_1", kind: "approval" })), "approval:final");
    assert.equal(dispatchLabel(node({ nodeId: "eval_1", kind: "evaluation" })), "evaluation:result");
    assert.equal(dispatchLabel(node({ nodeId: "intake_1", kind: "intake" })), "intake:brief");
  });

  it("A2. deferred budget allocation is deterministic, bounded and positive", () => {
    const m = mission("t_da2");
    const p = plan(m.taskId, ["n1", "fix_a", "n3"]);
    const first = allocateDeferredBudget(p, m, 200);
    const second = allocateDeferredBudget(p, m, 200);
    assert.deepEqual(first, second, "deterministic");
    assert.equal(first.taskId, m.taskId);
    assert.equal(first.allocations.length, 3);
    for (const item of first.allocations) {
      assert.ok(item.budgetTokens >= 1, "positive budget");
      assert.ok(item.expectedOutputTokens >= 1);
    }
    assert.ok(first.totalBudget <= 200 * 8, "bounded by the difficulty estimate");
    const tiny = allocateDeferredBudget(p, m, 1);
    assert.ok(tiny.totalBudget >= 1, "never zero");
  });

  it("A3. deferredBudget option drives the per-node output allowance", async () => {
    const { system, root } = await makePhase1System();
    try {
      const a = system.providers.find((p) => p.providerId === "mock-openai") as MockProvider;
      const m = mission("t_da3");
      const plan3 = plan(m.taskId, ["n1", "fix_a"]);
      const result = await system.executor.execute(m, plan3, { deferredBudget: true });
      assert.equal(result.state.status, "completed");
      assert.equal(a.lastRequest!.nodeId, "fix_a");
      const difficulty = new TaskDifficultyAgent().assess(m);
      const fixBudget = allocateDeferredBudget(plan3, m, difficulty.expectedInputTokens).allocations.find((item) => item.nodeId === "fix_a")!;
      assert.equal(a.lastRequest!.outputTokens, fixBudget.budgetTokens, "deferred budget applied to output allowance");
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// B. Deterministic evaluator
// ===========================================================================
describe("Phase 3.2 — B. deterministic evaluator", () => {
  it("B1. secret leaks are an immediate FAIL", () => {
    const m = mission("t_eb1");
    const evaluation = evaluateNode(node(), `نص طويل بما يكفي للاختبار ويحتوي ${SECRET} بالداخل.`, m, "t1");
    assert.equal(evaluation.verdict, "FAIL");
    assert.equal(evaluation.score, 0);
    assert.ok(evaluation.reasons.includes("secret_leak_detected"));
  });

  it("B2. empty and undersized outputs FAIL", () => {
    const m = mission("t_eb2");
    assert.equal(evaluateNode(node(), "", m, "t1").verdict, "FAIL");
    assert.equal(evaluateNode(node(), "x".repeat(MIN_OUTPUT_CHARS - 1), m, "t1").verdict, "FAIL");
    assert.ok(evaluateNode(node(), "x".repeat(MIN_OUTPUT_CHARS - 1), m, "t1").reasons.includes("output_too_short"));
  });

  it("B3. success criteria coverage decides PASS vs NEEDS_REVIEW vs FAIL", () => {
    const m = mission("t_eb3", { successCriteria: ["توصيات"] });
    const full = evaluateNode(node(), "تقرير طويل يغطي النتائج ويقدم توصيات واضحة وقابلة للتنفيذ.", m, "t1");
    assert.equal(full.verdict, "PASS");
    const partial = evaluateNode(node(), "نص طويل بما يكفي لكنه لا يذكر أي توصية على الإطلاق رغم طوله.", m, "t1");
    assert.ok(["NEEDS_REVIEW", "FAIL"].includes(partial.verdict), "partial coverage never PASS");
  });

  it("B4. evaluation is deterministic: identical inputs, identical verdicts", () => {
    const m = mission("t_eb4", { successCriteria: ["توصيات"] });
    const output = "تقرير طويل يغطي النتائج ويقدم توصيات واضحة وقابلة للتنفيذ مع أمثلة.";
    const a = evaluateNode(node(), output, m, "t1");
    const b = evaluateNode(node(), output, m, "t1");
    assert.deepEqual(a, b);
    assert.ok(a.score >= 0 && a.score <= 100);
    assert.equal(a.method, "deterministic_rules");
  });
});

// ===========================================================================
// C. Failure records
// ===========================================================================
describe("Phase 3.2 — C. failure records", () => {
  it("C1. records persist per task, are redacted, and survive a fresh ledger", async () => {
    const root = join(tmpdir(), `phase32_ledger_${Math.random().toString(36).slice(2)}`);
    await mkdir(root, { recursive: true });
    try {
      const ledger = new FailureLedger(root);
      const route = { providerId: "p-a", providerKind: "openai" as const, accountResourceId: "acct", modelId: "m", reason: "r", estimatedInputTokens: 1, estimatedOutputTokens: 1, estimatedLatencyMs: 1, estimatedCostUsd: 0, fallbackModelIds: [] };
      await ledger.record({ taskId: "t1", nodeId: "n1", phase: "execution", code: "RATE_LIMIT", message: `failing with ${SECRET} inside`, route, attempt: 0 });
      await ledger.record({ taskId: "t1", nodeId: "n1", phase: "recovery", code: "evaluation_failed:x", message: "بقي قصيرا", route: null, attempt: 1 });
      const fresh = new FailureLedger(root);
      const records = await fresh.read("t1");
      assert.equal(records.length, 2);
      assert.ok(!JSON.stringify(records).includes(SECRET), "messages redacted on disk");
      assert.equal(records[0].phase, "execution");
      assert.equal(records[0].code, "RATE_LIMIT");
      assert.equal(records[0].route?.modelId, "m");
      assert.equal(records[1].attempt, 1);
      const all = await fresh.listAll();
      assert.equal(all.length, 2);
    } finally {
      await clean(root);
    }
  });

  it("C2. recoveryBudget escalates deterministically and is bounded", () => {
    assert.equal(recoveryBudget(100, 0), 100);
    assert.equal(recoveryBudget(100, 1), 150);
    assert.equal(recoveryBudget(100, 2), 200);
    assert.equal(MAX_RECOVERY_ATTEMPTS, 2);
  });
});

// ===========================================================================
// D. Bounded recovery loop in the executor
// ===========================================================================
describe("Phase 3.2 — D. bounded recovery", () => {
  it("D1. evaluation FAIL triggers recovery; success after escalation completes the node", async () => {
    const a = scriptedProvider({
      providerId: "p-a",
      kind: "openai",
      modelId: "model-a",
      onExecute: (_request: CompletionRequest, call: number): ProviderExecutionResult => ({
        success: true,
        content: call === 1
          ? "x" // too short → FAIL
          : "تقرير طويل يقدم توصيات واضحة وقابلة للتنفيذ مع أمثلة مفصلة.",
        providerId: "p-a",
        modelId: "model-a",
        usage: emptyUsage(),
        latencyMs: 1,
        finishReason: "stop",
      }),
    });
    const { executor, ledger, root } = await makeExecutor([a], [{ providerId: "p-a", taskTypes: ["simple"], allowedModels: ["model-a"], actions: ["api_call"], policyStatus: "ALLOWED" }]);
    try {
      const m = mission("t_dr1", { successCriteria: ["توصيات"] });
      const result = await executor.execute(m, plan(m.taskId), { evaluate: true, recoveryAttempts: 2 });
      assert.equal(result.state.status, "completed");
      assert.equal(a.calls, 2, "one recovery re-run");
      const records = await ledger.read(m.taskId);
      assert.equal(records.length, 1);
      assert.equal(records[0].phase, "recovery");
      assert.ok(records[0].code.startsWith("evaluation_failed"));
    } finally {
      await clean(root);
    }
  });

  it("D2. persistent FAIL exhausts recovery and fails the task with records", async () => {
    const a = scriptedProvider({
      providerId: "p-a",
      kind: "openai",
      modelId: "model-a",
      onExecute: (): ProviderExecutionResult => ({
        success: true,
        content: "قصير",
        providerId: "p-a",
        modelId: "model-a",
        usage: emptyUsage(),
        latencyMs: 1,
        finishReason: "stop",
      }),
    });
    const { executor, ledger, root } = await makeExecutor([a], [{ providerId: "p-a", taskTypes: ["simple"], allowedModels: ["model-a"], actions: ["api_call"], policyStatus: "ALLOWED" }]);
    try {
      const m = mission("t_dr2");
      const result = await executor.execute(m, plan(m.taskId), { evaluate: true, recoveryAttempts: 2 });
      assert.equal(result.state.status, "failed");
      assert.ok(result.state.failedNodeIds.includes("n1"));
      const records = await ledger.read(m.taskId);
      assert.equal(records.length, MAX_RECOVERY_ATTEMPTS + 1, "2 recovery + 1 final evaluation record");
      assert.equal(records.filter((r) => r.phase === "recovery").length, 2);
      assert.equal(records.filter((r) => r.phase === "evaluation").length, 1);
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.equal(traces[0].result, "failure");
      assert.ok(traces[0].errors.some((e) => e.includes("evaluation_failed")), "evaluation failure surfaced in trace");
    } finally {
      await clean(root);
    }
  });

  it("D3. evaluation off by default: short output completes without recovery (backward compatible)", async () => {
    const a = scriptedProvider({
      providerId: "p-a",
      kind: "openai",
      modelId: "model-a",
      onExecute: (): ProviderExecutionResult => ({
        success: true,
        content: "x",
        providerId: "p-a",
        modelId: "model-a",
        usage: emptyUsage(),
        latencyMs: 1,
        finishReason: "stop",
      }),
    });
    const { executor, root } = await makeExecutor([a], [{ providerId: "p-a", taskTypes: ["simple"], allowedModels: ["model-a"], actions: ["api_call"], policyStatus: "ALLOWED" }]);
    try {
      const m = mission("t_dr3");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed", "no evaluation without opt-in");
      assert.equal(a.calls, 1, "single attempt");
    } finally {
      await clean(root);
    }
  });
});

function freshRoot(): string {
  return join(tmpdir(), `phase32_${Math.random().toString(36).slice(2)}`);
}

async function makePhase1System(): Promise<{
  system: ReturnType<typeof createPhase1System>;
  root: string;
  mock: MockProvider;
}> {
  const root = freshRoot();
  await mkdir(root, { recursive: true });
  const system = createPhase1System(root);
  const mock = system.providers.find((p) => p.providerId === "mock-openai") as MockProvider;
  return { system, root, mock };
}
