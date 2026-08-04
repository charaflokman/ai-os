import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { ModelRouter } from "../src/core/router.ts";
import { WorkflowExecutor } from "../src/core/executor.ts";
import { PolicyEngine } from "../src/core/policy.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { QuotaManager } from "../src/core/quotaManager.ts";
import { FileStateStore } from "../src/core/state.ts";
import { LocalTraceStore } from "../src/core/tracing.ts";
import { nowIso } from "../src/core/ids.ts";
import { SessionMemory, DEFAULT_MAX_ENTRIES, DEFAULT_MAX_TOTAL_CHARS } from "../src/core/sessionMemory.ts";
import { MockProvider } from "../src/providers/mockProvider.ts";
import type { AccountResource, MissionBrief, ProviderPolicy, QuotaSnapshot, WorkflowNode, WorkflowPlan } from "../src/core/types.ts";
import type { CapabilityMap, CompletionRequest, MockCompletionResult, ProviderAdapter, ProviderErrorClass, ProviderExecutionResult, ProviderHealth, Quota, Usage } from "../src/providers/types.ts";
import { defaultCapabilities } from "../src/providers/types.ts";

const SECRET = "sk-ant-api03-phase34-leak-1234567890abcdef";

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

function scriptedProvider(providerId: string, modelId: string): ProviderAdapter & { lastRequest: CompletionRequest | null } {
  const account = makeAccount(providerId, { authenticationMethod: "mock", quota: quotaFor(providerId, `acct_${providerId}_t`) });
  let lastRequest: CompletionRequest | null = null;
  const model: Parameters<MockProvider["listModels"]>[0] = {
    modelId,
    providerId,
    providerKind: "openai",
    displayName: modelId,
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
  return {
    providerId,
    providerKind: "openai",
    get lastRequest() { return lastRequest; },
    listModels() { return [{ ...model }]; },
    getAccount() { return { ...account, quota: account.quota ? { ...account.quota } : null, availableModels: [...account.availableModels] }; },
    getCapabilities() { return { ...defaultCapabilities() }; },
    estimateTokens(text: string) { return text ? Math.max(1, Math.ceil(text.length / 3.5)) : 0; },
    getQuota(): Quota {
      return { remaining: account.quota!.tpmRemaining, limit: account.quota!.tpmLimit, unit: "tokens", source: "ESTIMATED", confidence: "high", observedAt: nowIso() };
    },
    healthCheck(): ProviderHealth {
      return { status: "AVAILABLE", latencyMs: 10, checkedAt: nowIso() };
    },
    async execute(request: CompletionRequest): Promise<ProviderExecutionResult> {
      lastRequest = request;
      return {
        success: true,
        content: `result for ${request.nodeId}`,
        providerId,
        modelId: request.modelId,
        usage: { inputTokens: request.inputTokens, outputTokens: request.outputTokens, totalTokens: request.inputTokens + request.outputTokens, timestamp: nowIso(), source: "ESTIMATED" },
        latencyMs: 10,
        finishReason: "stop",
      };
    },
    complete(request: { taskId: string; nodeId: string; modelId: string; inputTokens: number; outputTokens: number }): MockCompletionResult {
      return { providerId, modelId: request.modelId, text: `[scripted ${request.nodeId}]`, inputTokens: request.inputTokens, outputTokens: request.outputTokens, latencyMs: 10 };
    },
    classifyError(error: unknown): ProviderErrorClass {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes("quota_exhausted")) return "QUOTA_EXHAUSTED";
      if (msg.includes("rate_limit")) return "RATE_LIMIT";
      if (msg.includes("timeout")) return "TIMEOUT";
      return "UNKNOWN_ERROR";
    },
  } as ProviderAdapter & { lastRequest: CompletionRequest | null };
}

function freshRoot(): string {
  return join(tmpdir(), `phase34_${Math.random().toString(36).slice(2)}`);
}

async function makeExecutor(providers: ProviderAdapter[], overrides?: ProviderPolicy[]): Promise<{
  executor: WorkflowExecutor;
  memory: SessionMemory;
  root: string;
}> {
  const root = freshRoot();
  await mkdir(root, { recursive: true });
  const accountRegistry = new AccountRegistry();
  for (const provider of providers) accountRegistry.register(provider.getAccount());
  const quotaManager = new QuotaManager();
  const policies: ProviderPolicy[] = overrides ?? providers.map((provider) => ({
    providerId: provider.providerId,
    taskTypes: ["simple"],
    allowedModels: [],
    actions: ["api_call"],
    policyStatus: "ALLOWED",
  }));
  const router = new ModelRouter(providers, new PolicyEngine(policies), { accountRegistry });
  const memory = new SessionMemory(root);
  const executor = new WorkflowExecutor(providers, router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, quotaManager, undefined, undefined, memory);
  return { executor, memory, root };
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
// A. SessionMemory primitives
// ===========================================================================
describe("Phase 3.4 — A. session memory primitives", () => {
  it("A1. records persist per task, are redacted, and survive a fresh instance", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      const memory = new SessionMemory(root);
      await memory.record("t_m1", "n1", `note with ${SECRET} inside`);
      await memory.record("t_m1", "n2", "note two");
      const fresh = new SessionMemory(root);
      const entries = await fresh.read("t_m1");
      assert.equal(entries.length, 2);
      assert.equal(entries[0].nodeId, "n1");
      assert.ok(!JSON.stringify(entries).includes(SECRET));
      assert.ok(!(await readFile(join(root, "t_m1.memory.json"), "utf8")).includes(SECRET));
      assert.equal((await fresh.read("t_m2")).length, 0, "per-task isolation");
    } finally {
      await clean(root);
    }
  });

  it("A2. bounds: entry count and total chars evict the oldest deterministically", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      const memory = new SessionMemory(root);
      for (let index = 0; index < 5; index += 1) {
        await memory.record("t_m2", `n${index}`, `entry ${index}`);
      }
      const entries = await memory.read("t_m2");
      assert.equal(entries.length, 5, "all five fit below the entry cap");
      assert.equal(entries[0].nodeId, "n0");
      const tiny = new SessionMemory(root);
      for (let index = 0; index < 4; index += 1) {
        await tiny.record("t_m2", `x${index}`, "b".repeat(40), { maxEntries: 4, maxTotalChars: 120 });
      }
      const bounded = await tiny.read("t_m2");
      const totalChars = bounded.reduce((sum, item) => sum + item.content.length, 0);
      assert.ok(totalChars <= 120, "total chars bounded");
      assert.ok(bounded.length < 4, "oldest dropped first");
      assert.ok(bounded.every((item) => item.nodeId.startsWith("x")), "x0 survives, earlier evicted");
    } finally {
      await clean(root);
    }
  });

  it("A3. digest verifies integrity and detects tampering", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      const memory = new SessionMemory(root);
      await memory.record("t_m3", "n1", "note a");
      await memory.record("t_m3", "n2", "note b");
      assert.equal(await memory.verify("t_m3"), true);
      const file = join(root, "t_m3.memory.json");
      const raw = JSON.parse(await readFile(file, "utf8"));
      raw.entries[1].content = "tampered";
      await writeFile(file, JSON.stringify(raw, null, 2), "utf8");
      assert.equal(await memory.verify("t_m3"), false, "tampering detected");
      assert.equal(await memory.verify("t_missing"), false, "missing memory fails verification");
    } finally {
      await clean(root);
    }
  });

  it("A4. render() produces a deterministic, budget-bounded Arabic section", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      const memory = new SessionMemory(root);
      await memory.record("t_m4", "n1", "معلومة أولى مهمة عن النتائج");
      await memory.record("t_m4", "n2", "معلومة ثانية عن التوصيات");
      const rendered = memory.render("t_m4");
      assert.ok(rendered.startsWith("## الذاكرة\n"));
      assert.ok(rendered.includes("n1"));
      assert.ok(rendered.includes("n2"));
      const again = memory.render("t_m4");
      assert.equal(rendered, again, "deterministic");
      const empty = memory.render("t_none");
      assert.equal(empty, "");
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// B. Executor integration
// ===========================================================================
describe("Phase 3.4 — B. executor session memory", () => {
  it("B1. completed nodes are remembered and the memory section feeds later prompts", async () => {
    const a = scriptedProvider("p-a", "model-a");
    const { executor, memory, root } = await makeExecutor([a]);
    try {
      const m = mission("t_mb1");
      const result = await executor.execute(m, plan(m.taskId, ["n1", "n2"]));
      assert.equal(result.state.status, "completed");
      const entries = await memory.read(m.taskId);
      assert.equal(entries.length, 2);
      assert.ok(entries.some((entry) => entry.nodeId === "n1"));
      assert.ok(entries.some((entry) => entry.nodeId === "n2"));
      assert.ok(a.lastRequest!.prompt.includes("الذاكرة"), "second node prompt carries the memory section");
      assert.ok(a.lastRequest!.prompt.includes("n1"), "first node outcome visible to the last node");
      assert.ok(await memory.verify(m.taskId), "memory intact after run");
    } finally {
      await clean(root);
    }
  });

  it("B2. failed nodes are remembered with their error code", async () => {
    const a = scriptedProvider("p-a", "model-a");
    const { executor, memory, root } = await makeExecutor([a], [{ providerId: "p-other", taskTypes: ["simple"], allowedModels: ["other"], actions: ["api_call"], policyStatus: "ALLOWED" }]);
    try {
      const m = mission("t_mb2");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "failed");
      const entries = await memory.read(m.taskId);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].nodeId, "n1");
      assert.ok(entries[0].content.includes("فشلت العقدة"), "failure remembered");
      assert.ok(await memory.verify(m.taskId), "memory intact after failure");
    } finally {
      await clean(root);
    }
  });

  it("B3. an executor built without a session memory store writes no memory files (component-optional unit contract)", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      // Phase 5 contract change (documented in phase-5-report.md): the
      // PRODUCTION composition (createPhase1System/createPhase2System) now wires
      // session memory; this test pins the executor-level optionality that
      // unit users still rely on (explicitly constructed without components).
      const provider = scriptedProvider("p-a", "model-a");
      const accountRegistry = new AccountRegistry();
      accountRegistry.register(provider.getAccount());
      const router = new ModelRouter([provider], new PolicyEngine([{ providerId: "p-a", taskTypes: ["simple"], allowedModels: [], actions: ["api_call"], policyStatus: "ALLOWED" }]), { accountRegistry });
      const executor = new WorkflowExecutor([provider], router, new FileStateStore(root), new LocalTraceStore(root));
      assert.deepEqual(executor.reliabilitySummary, { audit: false, sessionMemory: false, failureLedger: false });
      const m = mission("t_mb4");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
      const files = await readdir(root, { recursive: true });
      assert.ok(!files.some((file) => String(file).endsWith(".memory.json")), "no memory files written");
    } finally {
      await clean(root);
    }
  });
});
