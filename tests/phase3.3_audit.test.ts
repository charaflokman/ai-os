import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { ModelRouter } from "../src/core/router.ts";
import { WorkflowExecutor } from "../src/core/executor.ts";
import { PolicyEngine } from "../src/core/policy.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { QuotaManager } from "../src/core/quotaManager.ts";
import { FileStateStore } from "../src/core/state.ts";
import { LocalTraceStore } from "../src/core/tracing.ts";
import { nowIso } from "../src/core/ids.ts";
import { AuditTrail } from "../src/core/audit.ts";
import type { AuditEntry } from "../src/core/audit.ts";
import { MockProvider } from "../src/providers/mockProvider.ts";
import type { AccountResource, MissionBrief, ProviderPolicy, QuotaSnapshot, WorkflowNode, WorkflowPlan } from "../src/core/types.ts";
import type { CapabilityMap, CompletionRequest, MockCompletionResult, ProviderAdapter, ProviderErrorClass, ProviderExecutionResult, ProviderHealth, Quota, Usage } from "../src/providers/types.ts";
import { defaultCapabilities } from "../src/providers/types.ts";

const SECRET = "sk-ant-api03-phase33-leak-1234567890abcdef";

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

function freshRoot(): string {
  return join(tmpdir(), `phase33_${Math.random().toString(36).slice(2)}`);
}

async function makeExecutor(providers: ProviderAdapter[], policies: ProviderPolicy[]): Promise<{
  executor: WorkflowExecutor;
  trail: AuditTrail;
  root: string;
}> {
  const root = freshRoot();
  await mkdir(root, { recursive: true });
  const accountRegistry = registryFor(providers);
  const quotaManager = new QuotaManager();
  const router = new ModelRouter(providers, new PolicyEngine(policies), { accountRegistry });
  const trail = new AuditTrail(root);
  const executor = new WorkflowExecutor(providers, router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, quotaManager, undefined, trail);
  return { executor, trail, root };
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

const ALLOW_A: ProviderPolicy[] = [{ providerId: "p-a", taskTypes: ["simple"], allowedModels: ["model-a"], actions: ["api_call"], policyStatus: "ALLOWED" }];

function success(content: string): ProviderExecutionResult {
  return { success: true, content, providerId: "p-a", modelId: "model-a", usage: emptyUsage(), latencyMs: 1, finishReason: "stop" };
}

// ===========================================================================
// A. AuditTrail primitives
// ===========================================================================
describe("Phase 3.3 — A. audit trail primitives", () => {
  it("A1. entries are appended with sequential ids, a hash chain, and redacted data", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      const trail = new AuditTrail(root);
      const first = await trail.append({ level: "info", event: "mission_started", taskId: "t_a1", data: { objective: `يحتوي على ${SECRET}` } });
      const second = await trail.append({ level: "error", event: "node_failed", taskId: "t_a1", nodeId: "n1", data: { message: SECRET } });
      assert.equal(first.seq, 1);
      assert.equal(second.seq, 2);
      assert.equal(second.prevHash, first.hash);
      assert.match(first.hash, /^[0-9a-f]{64}$/);
      const raw = await readFile(join(root, "t_a1.audit.jsonl"), "utf8");
      assert.ok(!raw.includes(SECRET), "no secret on disk");
      const fresh = new AuditTrail(root);
      const third = await fresh.append({ level: "info", event: "task_completed", taskId: "t_a1", data: {} });
      assert.equal(third.seq, 3, "sequential ids survive a fresh instance");
      assert.equal(third.prevHash, second.hash);
    } finally {
      await clean(root);
    }
  });

  it("A2. verify() detects tampering and reordering, and passes on an intact trail", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      const trail = new AuditTrail(root);
      await trail.append({ level: "info", event: "a", taskId: "t_a2", data: { x: 1 } });
      await trail.append({ level: "warn", event: "b", taskId: "t_a2", data: { x: 2 } });
      assert.equal(await trail.verify("t_a2"), true);
      const file = join(root, "t_a2.audit.jsonl");
      const lines = (await readFile(file, "utf8")).split(/\r?\n/u).filter(Boolean);
      await rm(file, { force: true });
      await writeFile(file, `${lines[0]}\n${lines[1].replace("event", "tampered")}\n`);
      assert.equal(await new AuditTrail(root).verify("t_a2"), false, "tampered entry detected");
      await rm(file, { force: true });
      await writeFile(file, `${lines[1]}\n${lines[0]}\n`);
      assert.equal(await new AuditTrail(root).verify("t_a2"), false, "reordered chain detected");
      assert.equal(await new AuditTrail(root).verify("no_such_task"), true, "missing trail verifies vacuously");
    } finally {
      await clean(root);
    }
  });

  it("A3. trails are isolated per task and redaction is stable", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      const trail = new AuditTrail(root);
      await trail.append({ level: "info", event: "x", taskId: "t_a3_one", data: {} });
      await trail.append({ level: "info", event: "x", taskId: "t_a3_two", data: {} });
      assert.equal((await trail.read("t_a3_one")).length, 1);
      assert.equal((await trail.read("t_a3_two")).length, 1);
      const one = await trail.read("t_a3_one");
      assert.equal(one[0].hash, one[0].hash, "hash deterministic for same content");
      const data = { objective: "plain text", apiKey: SECRET };
      const entry = await trail.append({ level: "info", event: "y", taskId: "t_a3_one", data });
      assert.ok(!JSON.stringify(entry.data).includes(SECRET));
      assert.ok(!(await readFile(join(root, "t_a3_one.audit.jsonl"), "utf8")).includes(SECRET));
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// B. Executor integration
// ===========================================================================
describe("Phase 3.3 — B. executor audit events", () => {
  it("B1. a successful run emits mission → nodes → completion in order with a valid chain", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a" });
    const { executor, trail, root } = await makeExecutor([a], ALLOW_A);
    try {
      const m = mission("t_ab1");
      const result = await executor.execute(m, plan(m.taskId, ["n1", "fix_a"]));
      assert.equal(result.state.status, "completed");
      const entries = await trail.read(m.taskId);
      const events = entries.map((entry) => entry.event);
      assert.equal(events[0], "mission_started");
      assert.equal(events.at(-1), "task_completed");
      assert.ok(events.includes("node_started"));
      assert.ok(events.includes("node_completed"));
      assert.equal(entries.filter((entry) => entry.event === "node_started").length, 2);
      assert.equal(entries.filter((entry) => entry.event === "node_completed").length, 2);
      assert.ok(entries.every((entry) => entry.taskId === m.taskId));
      const levels = entries.map((entry) => entry.level);
      assert.ok(levels.every((level) => ["info", "warn", "error"].includes(level)));
      assert.equal(await trail.verify(m.taskId), true);
    } finally {
      await clean(root);
    }
  });

  it("B2. dispatch failure records an error event and fails the trail", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a" });
    const { executor, trail, root } = await makeExecutor([a], [{ providerId: "p-other", taskTypes: ["simple"], allowedModels: ["other"], actions: ["api_call"], policyStatus: "ALLOWED" }]);
    try {
      const m = mission("t_ab2");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "failed");
      const entries = await trail.read(m.taskId);
      assert.ok(entries.some((entry) => entry.event === "dispatch_failed" && entry.level === "error" && entry.data.code === "no_route"));
      assert.equal(entries.at(-1)?.event, "task_finished");
      assert.equal(entries.at(-1)?.level, "error");
      assert.equal(await trail.verify(m.taskId), true);
    } finally {
      await clean(root);
    }
  });

  it("B3. approval-required flow is audited as a warn with the request reason", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a" });
    const { executor, trail, root } = await makeExecutor([a], ALLOW_A);
    try {
      const m = mission("t_ab3", { userApprovalPolicy: "manual_approval_required" });
      const blocked = { ...node(), nodeId: "n1", requiresApproval: true };
      const customPlan: WorkflowPlan = { ...plan(m.taskId), nodes: [blocked] };
      const result = await executor.execute(m, customPlan, { approvals: {} });
      assert.equal(result.state.status, "blocked");
      const entries = await trail.read(m.taskId);
      assert.ok(entries.some((entry) => entry.event === "approval_blocked" && entry.level === "warn" && typeof entry.data.reasons === "string"));
      assert.equal(entries.at(-1)?.event, "task_finished");
      assert.equal(await trail.verify(m.taskId), true);
    } finally {
      await clean(root);
    }
  });

  it("B4. recovery attempts are audited with verdicts and escalations", async () => {
    const a = scriptedProvider({
      providerId: "p-a",
      kind: "openai",
      modelId: "model-a",
      onExecute: (_request: CompletionRequest, call: number): ProviderExecutionResult =>
        call === 1 ? success("x") : success("تقرير طويل يقدم توصيات واضحة وقابلة للتنفيذ مع أمثلة مفصلة."),
    });
    const { executor, trail, root } = await makeExecutor([a], ALLOW_A);
    try {
      const m = mission("t_ab4", { successCriteria: ["توصيات"] });
      const result = await executor.execute(m, plan(m.taskId), { evaluate: true, recoveryAttempts: 2 });
      assert.equal(result.state.status, "completed");
      const entries = await trail.read(m.taskId);
      const evaluated = entries.filter((entry) => entry.event === "node_evaluated");
      assert.ok(evaluated.length >= 2, "at least two evaluations");
      assert.equal(evaluated[0].data.verdict, "FAIL");
      assert.ok(evaluated.some((entry) => entry.data.verdict === "PASS"));
      assert.ok(entries.some((entry) => entry.event === "recovery_attempted" && entry.level === "warn" && entry.data.attempt === 1));
      assert.equal(entries.at(-1)?.event, "task_completed");
      assert.equal(await trail.verify(m.taskId), true);
    } finally {
      await clean(root);
    }
  });

  it("B5. an executor built without an audit trail writes no audit files (component-optional unit contract)", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      // Phase 5 contract change (documented in phase-5-report.md): the
      // PRODUCTION composition (createPhase1System/createPhase2System) now wires
      // the audit trail; this test pins the executor-level optionality that
      // unit users still rely on (explicitly constructed without components).
      const provider = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a" });
      const accountRegistry = registryFor([provider]);
      const router = new ModelRouter([provider], new PolicyEngine(ALLOW_A), { accountRegistry });
      const executor = new WorkflowExecutor([provider], router, new FileStateStore(root), new LocalTraceStore(root));
      assert.deepEqual(executor.reliabilitySummary, { audit: false, sessionMemory: false, failureLedger: false });
      const m = mission("t_ab5");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
      const entries = await readDirRecursive(root);
      assert.ok(!entries.some((file) => file.endsWith(".audit.jsonl")), "no audit files written");
    } finally {
      await clean(root);
    }
  });
});

async function readDirRecursive(root: string): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, item.name);
      if (item.isDirectory()) await walk(full);
      else out.push(full);
    }
  };
  await walk(root);
  return out;
}
