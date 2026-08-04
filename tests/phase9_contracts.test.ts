import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createPhase1System, createPhase2System } from "../src/core/system.ts";
import { ModelRouter } from "../src/core/router.ts";
import { WorkflowExecutor } from "../src/core/executor.ts";
import { PolicyEngine } from "../src/core/policy.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { QuotaManager } from "../src/core/quotaManager.ts";
import { FileStateStore } from "../src/core/state.ts";
import { LocalTraceStore } from "../src/core/tracing.ts";
import { RETRYABLE_ERROR_CLASSES } from "../src/core/retry.ts";
import { STATUS_JSON_SCHEMA_VERSION, STATUS_JSON_MAX_TASKS } from "../src/core/ops.ts";
import { nowIso } from "../src/core/ids.ts";
import { MockProvider } from "../src/providers/mockProvider.ts";
import type { AccountResource, MissionBrief, ProviderPolicy, QuotaSnapshot, TaskState, WorkflowPlan } from "../src/core/types.ts";
import type { CapabilityMap, CompletionRequest, MockCompletionResult, ProviderAdapter, ProviderErrorClass, ProviderExecutionResult, ProviderHealth, Quota, Usage } from "../src/providers/types.ts";
import { defaultCapabilities } from "../src/providers/types.ts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = join(fileURLToPath(new URL("..", import.meta.url)));

/** The complete, closed set of provider error classes (never extended ad hoc). */
const ALL_ERROR_CLASSES: ReadonlySet<string> = new Set([
  "AUTH_ERROR",
  "RATE_LIMIT",
  "QUOTA_EXHAUSTED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "INVALID_REQUEST",
  "MODEL_UNAVAILABLE",
  "CONTEXT_TOO_LARGE",
  "MALFORMED_RESPONSE",
  "POLICY_BLOCK",
  "PROVIDER_ERROR",
  "UNKNOWN_ERROR",
]);

/** Executor error-string contract: `providerId/modelId: CODE` followed by an optional message. */
const ERROR_STRING_PATTERN = /^\S+\/\S+: ([A-Z_]+)( .*)?$/u;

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

function mission(taskId: string): MissionBrief {
  return {
    taskId,
    objective: "اكتب تقريرا قصيرا عن خطة محلية",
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

function plan(taskId: string): WorkflowPlan {
  return {
    taskId,
    planId: `plan_${taskId}`,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    nodes: [
      {
        nodeId: "n1",
        kind: "research",
        title: "n1",
        status: "pending",
        dependsOn: [],
        assignedTo: "executive",
        expectedTokens: 50,
        verification: ["المخرجات قابلة للتحقق"],
        requiresApproval: false,
      },
    ],
  };
}

function emptyUsage(): Usage {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp: nowIso(), source: "ESTIMATED" };
}

function taskState(taskId: string, overrides: Partial<TaskState> = {}): TaskState {
  return {
    taskId,
    status: "completed",
    currentNodeId: null,
    completedNodeIds: [],
    failedNodeIds: [],
    approvals: [],
    routeHistory: [],
    inFlight: null,
    warnings: [],
    updatedAt: nowIso(),
    ...overrides,
  };
}

function scriptedProvider(options: {
  providerId: string;
  kind: "openai" | "anthropic" | "google_gemini" | "openrouter" | "local";
  modelId: string;
  qualityScore?: number;
  onExecute?: (request: CompletionRequest) => ProviderExecutionResult | Promise<ProviderExecutionResult>;
}): ProviderAdapter & { calls: number } {
  let calls = 0;
  const account = makeAccount(options.providerId, { quota: quotaFor(options.providerId, `acct_${options.providerId}_t`) });
  const model: Parameters<MockProvider["listModels"]>[0] = {
    modelId: options.modelId,
    providerId: options.providerId,
    providerKind: options.kind,
    displayName: options.modelId,
    taskTypes: ["simple", "summary"],
    contextWindowTokens: 32_000,
    supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true },
    inputCostPerMillion: 0.5,
    outputCostPerMillion: 1.5,
    latencyMs: 200,
    qualityScore: options.qualityScore ?? 0.8,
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
      if (msg.includes("auth")) return "AUTH_ERROR";
      return "UNKNOWN_ERROR";
    },
  } as ProviderAdapter & { calls: number };
}

async function makeExecutor(providers: ProviderAdapter[], policies: ProviderPolicy[]): Promise<{
  executor: WorkflowExecutor;
  root: string;
}> {
  const root = join(tmpdir(), `p9_${Math.random().toString(36).slice(2)}`);
  await mkdir(root, { recursive: true });
  const registry = new AccountRegistry();
  for (const provider of providers) registry.register(provider.getAccount());
  const router = new ModelRouter(providers, new PolicyEngine(policies), { accountRegistry: registry });
  const executor = new WorkflowExecutor(providers, router, new FileStateStore(root), new LocalTraceStore(root), registry, new QuotaManager());
  return { executor, root };
}

async function clean(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

/** CLI fixture with an empty "workspace" task root. */
async function cliFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "p9_cli_"));
  await mkdir(join(root, "workspace"), { recursive: true });
  return root;
}

/** Run the CLI in a fixture and capture BOTH the exit code and stdout. */
async function runCli(root: string, args: string[]): Promise<{ stdout: string; code: number }> {
  try {
    const { stdout } = await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), ...args], { cwd: root, timeout: 60_000 });
    return { stdout, code: 0 };
  } catch (error) {
    const e = error as Error & { code: number; stdout: string };
    return { stdout: e.stdout ?? "", code: e.code ?? 1 };
  }
}

async function writeTask(root: string, taskId: string, state: TaskState): Promise<void> {
  await mkdir(join(root, "workspace", taskId), { recursive: true });
  await writeFile(join(root, "workspace", taskId, "state.json"), `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

// ===========================================================================
// A. CLI exit-code contract (every command, success and failure paths)
// ===========================================================================
describe("Phase 9 — A. CLI exit-code contract", () => {
  it("A1. success paths exit 0: start, providers, models, quota, status (human+json, empty), clean", async () => {
    const root = await cliFixture();
    try {
      const success = [
        ["start"],
        ["providers"],
        ["models"],
        ["quota"],
        ["status"],
        ["status", "--json"],
        ["clean", "--dry-run"],
        ["clean"],
      ];
      for (const args of success) {
        const result = await runCli(root, args);
        assert.equal(result.code, 0, `${args.join(" ")} must exit 0, got ${result.code}`);
      }
    } finally {
      await clean(root);
    }
  });

  it("A2. status <existing-task> exits 0 in both human and json modes", async () => {
    const root = await cliFixture();
    try {
      await writeTask(root, "t_ok", taskState("t_ok"));
      const human = await runCli(root, ["status", "t_ok"]);
      assert.equal(human.code, 0);
      assert.match(human.stdout, /t_ok/u);
      const json = await runCli(root, ["status", "t_ok", "--json"]);
      assert.equal(json.code, 0);
      const parsed = JSON.parse(json.stdout) as { taskId: string; found: boolean };
      assert.equal(parsed.taskId, "t_ok");
    } finally {
      await clean(root);
    }
  });

  it("A3. failure paths exit 1: unknown command, task without objective, unknown task, corrupted task", async () => {
    const root = await cliFixture();
    try {
      await mkdir(join(root, "workspace", "t_broken"), { recursive: true });
      await writeFile(join(root, "workspace", "t_broken", "state.json"), "{nope", "utf8");
      const failures: string[][] = [
        ["unknowncmd"],
        ["task"],
        ["status", "t_missing"],
        ["status", "t_missing", "--json"],
        ["status", "t_broken"],
        ["status", "t_broken", "--json"],
      ];
      for (const args of failures) {
        const result = await runCli(root, args);
        assert.equal(result.code, 1, `${args.join(" ")} must exit 1, got ${result.code}`);
      }
    } finally {
      await clean(root);
    }
  });

  it("A4. doctor exits 0 on a healthy project and 1 on a broken one", async () => {
    const good = await mkdtemp(join(tmpdir(), "p9_doc_"));
    try {
      await mkdir(join(good, "src", "cli"), { recursive: true });
      await mkdir(join(good, "private"), { recursive: true });
      await mkdir(join(good, "workspace"), { recursive: true });
      await writeFile(join(good, "package.json"), "{}\n", "utf8");
      await writeFile(join(good, "src", "cli", "index.ts"), "", "utf8");
      await writeFile(join(good, ".env.example"), "", "utf8");
      await writeFile(join(good, ".gitignore"), ".env\nprivate/\nworkspace/\n", "utf8");
      await writeFile(join(good, "private", "accounts.local.json"), `${JSON.stringify({ accounts: [] }, null, 2)}\n`, "utf8");
      const ok = await runCli(good, ["doctor"]);
      assert.equal(ok.code, 0, `doctor on a healthy project must exit 0, got ${ok.code}`);
    } finally {
      await clean(good);
    }

    const bad = await mkdtemp(join(tmpdir(), "p9_doc2_"));
    try {
      const broken = await runCli(bad, ["doctor"]);
      assert.equal(broken.code, 1, `doctor without a project must exit 1, got ${broken.code}`);
    } finally {
      await clean(bad);
    }
  });
});

// ===========================================================================
// B. status --json strict shape contract (versioned schema)
// ===========================================================================
describe("Phase 9 — B. status --json shape contract", () => {
  it("B1. top-level, workspace, task and provider views expose exactly the documented keys", async () => {
    const root = await cliFixture();
    try {
      const { stdout } = await runCli(root, ["status", "--json"]);
      assert.deepEqual(Object.keys(JSON.parse(stdout)).sort(), ["generatedAt", "health", "providers", "schemaVersion", "tasks", "workspace"]);
      const parsed = JSON.parse(stdout) as {
        schemaVersion: number;
        health: string;
        workspace: Record<string, unknown>;
        tasks: unknown[];
        providers: Array<Record<string, unknown>>;
      };
      assert.equal(parsed.schemaVersion, STATUS_JSON_SCHEMA_VERSION);
      assert.ok(["healthy", "degraded", "unknown"].includes(parsed.health));
      assert.deepEqual(Object.keys(parsed.workspace).sort(), ["active", "byStatus", "corrupted", "interrupted", "orphanedRecords", "staleTempFiles", "totalTasks"]);
      assert.deepEqual(parsed.providers[0] ? Object.keys(parsed.providers[0]).sort() : [], ["providerId", "quota", "status"]);
    } finally {
      await clean(root);
    }
  });

  it("B2. task views expose exactly the documented keys and the list is bounded to STATUS_JSON_MAX_TASKS", async () => {
    const root = await cliFixture();
    try {
      for (let index = 0; index < 60; index += 1) {
        await writeTask(root, `t_bounded_${String(index).padStart(2, "0")}`, taskState(`t_bounded_${String(index).padStart(2, "0")}`));
      }
      const { stdout } = await runCli(root, ["status", "--json"]);
      const parsed = JSON.parse(stdout) as { workspace: { totalTasks: number }; tasks: Array<Record<string, unknown>> };
      assert.equal(parsed.workspace.totalTasks, 60);
      assert.equal(parsed.tasks.length, STATUS_JSON_MAX_TASKS, "tasks must be bounded to the documented cap");
      for (const task of parsed.tasks) {
        assert.deepEqual(Object.keys(task).sort(), ["health", "operational", "status", "taskId", "updatedAt", "warnings"]);
      }
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// C. Provider error-class discipline across every registered provider
// ===========================================================================
describe("Phase 9 — C. error-class discipline", () => {
  it("C1. every registered provider (mock and real) classifies errors into the closed 12-class set", () => {
    const system = createPhase2System();
    const battery = [
      "HTTP 429 Too Many Requests",
      "provider_timeout:deadline",
      "ECONNREFUSED",
      "HTTP 401 Unauthorized",
      "provider_unavailable:downstream",
      "model_unavailable:gpt-x",
      "context_too_large",
      "invalid_request format",
      "HTTP 403 Forbidden",
      "quota_exhausted:acct",
      "policy_block: PROHIBITED",
      "something completely unknown",
    ];
    for (const provider of system.providers) {
      for (const message of battery) {
        const code = provider.classifyError(new Error(message));
        assert.ok(ALL_ERROR_CLASSES.has(code), `${provider.providerId} classified "${message}" as ${code} — not in the closed set`);
      }
      assert.ok(ALL_ERROR_CLASSES.has(provider.classifyError("provider_malformed_response:x")));
      assert.ok(ALL_ERROR_CLASSES.has(provider.classifyError(42)));
      assert.ok(ALL_ERROR_CLASSES.has(provider.classifyError(null)));
    }
  });

  it("C2. mock provider result errors carry classified codes, never free-form strings", () => {
    const provider = new MockProvider("mock-openai", "openai", {
      accountResourceId: "acct_c2",
      providerId: "mock-openai",
      accountIdentifier: "c2",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: ["m"],
      quota: quotaFor("mock-openai", "acct_c2"),
      lastPolicyVerification: null,
    }, [{
      modelId: "m",
      providerId: "mock-openai",
      providerKind: "openai",
      displayName: "M",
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
    }]);
    const request: CompletionRequest = { taskId: "t", nodeId: "n", modelId: "m", inputTokens: 10, outputTokens: 10 };
    provider.timeoutNext = true;
    assert.ok(ALL_ERROR_CLASSES.has(provider.execute(request).error!.code));
    provider.failNext = true;
    assert.ok(ALL_ERROR_CLASSES.has(provider.execute(request).error!.code));
    provider.malformedNext = true;
    assert.ok(ALL_ERROR_CLASSES.has(provider.execute(request).error!.code));
  });
});

// ===========================================================================
// D. Retryable-classification contract (retry vs fallback)
// ===========================================================================
describe("Phase 9 — D. retryable classification", () => {
  it("D1. the retryable set is exactly the four recoverable classes; the other eight are not retryable", () => {
    assert.deepEqual([...RETRYABLE_ERROR_CLASSES].sort(), ["NETWORK_ERROR", "PROVIDER_ERROR", "RATE_LIMIT", "TIMEOUT"]);
    for (const code of ["AUTH_ERROR", "QUOTA_EXHAUSTED", "INVALID_REQUEST", "MODEL_UNAVAILABLE", "CONTEXT_TOO_LARGE", "MALFORMED_RESPONSE", "POLICY_BLOCK", "UNKNOWN_ERROR"] as const) {
      assert.ok(!RETRYABLE_ERROR_CLASSES.has(code), `${code} must not be retryable`);
    }
  });

  it("D2. a non-retryable error (AUTH_ERROR) with a retryPolicy still gets zero same-route retries and moves straight to fallback", async () => {
    let aCalls = 0;
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a", qualityScore: 0.95 });
    a.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> => {
      aCalls += 1;
      return { success: false, content: "", providerId: "p-a", modelId: request.modelId, usage: emptyUsage(), latencyMs: 1, finishReason: "error", error: { code: "AUTH_ERROR", message: "bad key" } };
    };
    const b = scriptedProvider({ providerId: "p-b", kind: "openai", modelId: "model-b", qualityScore: 0.7 });
    const { executor, root } = await makeExecutor([a, b], [
      { providerId: "p-a", taskTypes: ["simple"], allowedModels: ["model-a"], actions: ["api_call"], policyStatus: "ALLOWED" },
      { providerId: "p-b", taskTypes: ["simple"], allowedModels: ["model-b"], actions: ["api_call"], policyStatus: "ALLOWED" },
    ]);
    try {
      const m = mission("t_d2");
      const result = await executor.execute(m, plan(m.taskId), {
        retryPolicy: { maxRetries: 3, baseDelayMs: 1, maxDelayMs: 5, jitterMs: 0 },
      });
      assert.equal(result.state.status, "completed");
      assert.equal(aCalls, 1, "AUTH_ERROR must not retry on the same route even with a retryPolicy");
      assert.equal(result.state.routeHistory[0].modelId, "model-b", "must fall back to a different route");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.equal(traces[0].fallbackUsed, true);
      assert.equal(traces[0].retries, 1, "the fallback hop is the only retry");
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// E. Executor error-string discipline (no fabricated codes)
// ===========================================================================
describe("Phase 9 — E. executor error strings", () => {
  it("E1. every provider/model error string in a failure trace carries a classified code in the closed set", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a", qualityScore: 0.95 });
    a.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> => {
      return { success: false, content: "", providerId: "p-a", modelId: request.modelId, usage: emptyUsage(), latencyMs: 1, finishReason: "error", error: { code: "UNKNOWN_ERROR", message: "boom" } };
    };
    const b = scriptedProvider({ providerId: "p-b", kind: "openai", modelId: "model-b", qualityScore: 0.7 });
    b.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> => {
      return { success: false, content: "", providerId: "p-b", modelId: request.modelId, usage: emptyUsage(), latencyMs: 1, finishReason: "error", error: { code: "MODEL_UNAVAILABLE", message: "gone" } };
    };
    const { executor, root } = await makeExecutor([a, b], [
      { providerId: "p-a", taskTypes: ["simple"], allowedModels: ["model-a"], actions: ["api_call"], policyStatus: "ALLOWED" },
      { providerId: "p-b", taskTypes: ["simple"], allowedModels: ["model-b"], actions: ["api_call"], policyStatus: "ALLOWED" },
    ]);
    try {
      const m = mission("t_e1");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "failed");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      const errorEntry = traces.find((trace) => trace.result === "failure");
      assert.ok(errorEntry, "a failure trace must exist");
      const errorString = errorEntry.errors[0];
      assert.ok(errorString.length > 0, "failure trace must carry the error string");
      const segments = errorString.split("; ").filter((part) => part.length > 0);
      assert.ok(segments.length > 0);
      for (const segment of segments) {
        const match = ERROR_STRING_PATTERN.exec(segment);
        assert.ok(match, `error segment "${segment}" must match provider/model: CODE`);
        assert.ok(ALL_ERROR_CLASSES.has(match[1]), `code ${match[1]} must be in the closed set`);
      }
    } finally {
      await clean(root);
    }
  });

  it("E2. a successful fallback trace records fallbackUsed and the primary's classified error verbatim", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a", qualityScore: 0.95 });
    a.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> => {
      return { success: false, content: "", providerId: "p-a", modelId: request.modelId, usage: emptyUsage(), latencyMs: 1, finishReason: "error", error: { code: "CONTEXT_TOO_LARGE", message: "window exceeded" } };
    };
    const b = scriptedProvider({ providerId: "p-b", kind: "openai", modelId: "model-b", qualityScore: 0.7 });
    const { executor, root } = await makeExecutor([a, b], [
      { providerId: "p-a", taskTypes: ["simple"], allowedModels: ["model-a"], actions: ["api_call"], policyStatus: "ALLOWED" },
      { providerId: "p-b", taskTypes: ["simple"], allowedModels: ["model-b"], actions: ["api_call"], policyStatus: "ALLOWED" },
    ]);
    try {
      const m = mission("t_e2");
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.equal(traces[0].fallbackUsed, true);
      const classified = traces[0].errors.find((entry: string) => entry.includes("CONTEXT_TOO_LARGE"));
      assert.ok(classified, `classified primary error must appear in the trace, got ${JSON.stringify(traces[0].errors)}`);
      assert.ok(ERROR_STRING_PATTERN.exec(classified));
    } finally {
      await clean(root);
    }
  });
});
