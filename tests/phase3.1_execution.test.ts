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
import { LocalTraceStore, redactSecrets } from "../src/core/tracing.ts";
import { nowIso } from "../src/core/ids.ts";
import { ContextAssembler, budgetForModel } from "../src/core/contextAssembler.ts";
import { validateJsonAgainstSchema } from "../src/core/schema.ts";
import { createSafeToolRegistry, formatToolResult } from "../src/core/tools.ts";
import { backoffDelayMs, DEFAULT_RETRY_POLICY, MAX_RETRY_AFTER_MS } from "../src/core/retry.ts";
import { parseSseStream } from "../src/core/sse.ts";
import { MockProvider } from "../src/providers/mockProvider.ts";
import { OpenAIProvider } from "../src/providers/openai/openaiProvider.ts";
import type { AccountResource, MissionBrief, ProviderPolicy, QuotaSnapshot, WorkflowPlan } from "../src/core/types.ts";
import type { CapabilityMap, CompletionRequest, MockCompletionResult, ProviderAdapter, ProviderErrorClass, ProviderExecutionResult, ProviderHealth, Quota, Usage } from "../src/providers/types.ts";
import { defaultCapabilities } from "../src/providers/types.ts";

const SECRET = "sk-ant-api03-phase31-leak-1234567890abcdef";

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
      verification: ["المخرجات قابلة للتحقق"],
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
  contextWindow?: number;
  qualityScore?: number;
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
  root: string;
}> {
  const root = join(tmpdir(), `phase31_${Math.random().toString(36).slice(2)}`);
  await mkdir(root, { recursive: true });
  const accountRegistry = registryFor(providers);
  const quotaManager = new QuotaManager();
  const router = new ModelRouter(providers, new PolicyEngine(policies), { accountRegistry });
  const executor = new WorkflowExecutor(providers, router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, quotaManager);
  return { executor, router, accountRegistry, root };
}

async function clean(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

function freshRoot(): string {
  return join(tmpdir(), `phase31_${Math.random().toString(36).slice(2)}`);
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

const RESULT_SCHEMA = {
  type: "object",
  required: ["result"],
  properties: { result: { type: "string" } },
} as const;

// ===========================================================================
// A. Context assembly — deterministic, bounded, token-aware, redacted
// ===========================================================================
describe("Phase 3.1 — A. context assembly", () => {
  it("A1. mission context, constraints, resources, success criteria and node instructions reach the provider", async () => {
    const { system, root, mock } = await makePhase1System();
    try {
      const m = mission("t_a1", {
        objective: "حل المشكلة أ",
        context: "سياق المشكلة: الطقس حار والموارد محدودة",
        constraints: ["لا يستخدم شبكة", "مهلة 5 دقائق"],
        resources: ["تقرير داخلي", "بيانات 2026"],
        successCriteria: ["النتيجة منسقة", "المصادر موثقة"],
      });
      const result = await system.executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
      const prompt = mock.lastRequest!.prompt;
      assert.ok(prompt.includes("## المهمة"), "objective section");
      assert.ok(prompt.includes("حل المشكلة أ"), "objective content");
      assert.ok(prompt.includes("## السياق"), "context section");
      assert.ok(prompt.includes("الطقس حار"), "context content");
      assert.ok(prompt.includes("## القيود"), "constraints section");
      assert.ok(prompt.includes("لا يستخدم شبكة"), "constraints content");
      assert.ok(prompt.includes("## الموارد"), "resources section");
      assert.ok(prompt.includes("بيانات 2026"), "resources content");
      assert.ok(prompt.includes("## معايير النجاح"), "success criteria section");
      assert.ok(prompt.includes("المصادر موثقة"), "success criteria content");
      assert.ok(prompt.includes("## تعليمات العقدة"), "node instructions section");
      assert.ok(prompt.includes("المخرجات قابلة للتحقق"), "node verification content");
    } finally {
      await clean(root);
    }
  });

  it("A2. assembly is deterministic and bounded to the model budget", async () => {
    assert.equal(budgetForModel(8000, 1000), 8000 - 1000 - 512);
    assert.equal(budgetForModel(8000, 8000), 1, "never below 1");
    const assembler = new ContextAssembler();
    const big = Array.from({ length: 200 }, (_, i) => `كلمة ${i} مكررة للاختبار`).join(" ");
    const result = assembler.assemble(
      [
        { name: "أ", content: big, priority: 100 },
        { name: "ب", content: "نص قصير", priority: 50 },
      ],
      200
    );
    assert.ok(result.truncated, "must be flagged as truncated");
    assert.ok(result.prompt.includes("… (تم اقتطاع السياق لتجاوز حد التوكنات)"), "truncation marker present");
    assert.ok(result.includedSections.includes("أ"), "first section retained");
    assert.ok(result.droppedSections.includes("ب"), "lower priority section dropped");
    assert.ok(result.totalTokens <= result.budget, "bounded");
    const again = assembler.assemble(
      [
        { name: "أ", content: big, priority: 100 },
        { name: "ب", content: "نص قصير", priority: 50 },
      ],
      200
    );
    assert.deepEqual(again, result, "deterministic: identical inputs, identical output");
  });

  it("A3. secrets in mission context are redacted before reaching the provider", async () => {
    const { system, root, mock } = await makePhase1System();
    try {
      const m = mission("t_a3", { context: `السر هنا: ${SECRET} ويجب ألا يتسرب` });
      const result = await system.executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
      const prompt = mock.lastRequest!.prompt;
      assert.ok(!prompt.includes(SECRET), "secret must never reach the provider");
      assert.ok(prompt.includes("[REDACTED]"), "redaction marker present");
    } finally {
      await clean(root);
    }
  });

  it("A4. outputs of completed nodes are included as prior results for later nodes", async () => {
    const { system, root, mock } = await makePhase1System();
    try {
      const m = mission("t_a4");
      const result = await system.executor.execute(m, plan(m.taskId, ["n1", "n2"]));
      assert.equal(result.state.status, "completed");
      assert.equal(mock.lastRequest!.nodeId, "n2");
      assert.ok(mock.lastRequest!.prompt.includes("## النتائج السابقة"), "prior results section");
      assert.ok(mock.lastRequest!.prompt.includes("[n1]"), "prior node output included");
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// B. Structured output — schema validation with provider-native JSON mode
// ===========================================================================
describe("Phase 3.1 — B. structured output", () => {
  it("B1. outputSchema passes validation and completes with parseable JSON", async () => {
    const { system, root, mock } = await makePhase1System();
    try {
      const m = mission("t_b1");
      const result = await system.executor.execute(m, plan(m.taskId), { outputSchema: RESULT_SCHEMA });
      assert.equal(result.state.status, "completed");
      assert.ok(mock.lastRequest!.outputSchema !== undefined, "schema forwarded in request");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.equal(traces[0].result, "success");
    } finally {
      await clean(root);
    }
  });

  it("B2. schema mismatch fails the route with a schema_invalid error", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a", qualityScore: 0.95 });
    a.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> => ({
      success: true,
      content: JSON.stringify({ wrong: true }),
      providerId: "p-a",
      modelId: request.modelId,
      usage: { inputTokens: request.inputTokens, outputTokens: request.outputTokens, totalTokens: request.inputTokens + request.outputTokens, timestamp: nowIso(), source: "ESTIMATED" },
      latencyMs: 1,
      finishReason: "stop",
    });
    const { executor, root } = await makeExecutor([a], [{ providerId: "p-a", taskTypes: ["simple"], allowedModels: ["model-a"], actions: ["api_call"], policyStatus: "ALLOWED" }]);
    try {
      const m = mission("t_b2");
      const result = await executor.execute(m, plan(m.taskId), { outputSchema: RESULT_SCHEMA });
      assert.equal(result.state.status, "failed");
      assert.ok(result.state.failedNodeIds.includes("n1"));
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.ok(traces[0].errors.some((e) => e.includes("schema_invalid")), "schema_invalid in trace");
    } finally {
      await clean(root);
    }
  });

  it("B3. OpenAI provider receives provider-native structured output and tool schema", async () => {
    let capturedBody: Record<string, unknown> | null = null;
    const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({
        choices: [{ message: { role: "assistant", content: "ok", tool_calls: undefined }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const provider = new OpenAIProvider("openai", "sk-test-key", makeAccount("openai", { authenticationMethod: "api_key" }), ["gpt-4o-mini"], fetchImpl as unknown as typeof fetch);
    const result = await provider.execute({
      taskId: "t",
      nodeId: "n",
      modelId: "gpt-4o-mini",
      inputTokens: 10,
      outputTokens: 5,
      prompt: "hi",
      outputSchema: RESULT_SCHEMA,
      tools: [{ name: "math.evaluate", description: "d", argsSchema: { type: "object", properties: {}, required: [] } }],
    });
    assert.equal(result.success, true);
    assert.equal((capturedBody!.response_format as { type?: string })?.type, "json_object", "JSON mode requested");
    const tools = capturedBody!.tools as Array<{ type?: string; function?: { name?: string } }>;
    assert.equal(tools.length, 1);
    assert.equal(tools[0].type, "function");
    assert.equal(tools[0].function!.name, "math.evaluate");
    assert.equal(capturedBody!.tool_choice, "auto");
  });
});

// ===========================================================================
// C. Tool loop — allowlist, bounds, redacted results
// ===========================================================================
describe("Phase 3.1 — C. tool loop", () => {
  it("C1. allowlisted tool calls are executed and their results fed back", async () => {
    const { system, root, mock } = await makePhase1System();
    try {
      mock.nextToolCalls = [{ id: "call_1", name: "math.evaluate", arguments: { expression: "2 + 3 * 4" } }];
      const m = mission("t_c1");
      const result = await system.executor.execute(m, plan(m.taskId), { toolAllowlist: ["math.evaluate"] });
      assert.equal(result.state.status, "completed");
      assert.ok(result.state.completedNodeIds.includes("n1"));
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.ok(traces[0].toolsUsed.includes("math.evaluate"), "tool recorded in trace");
      assert.equal(traces[0].errors.length, 0, "no errors on the happy path");
      assert.ok(mock.lastRequest!.toolHistory?.some((h) => h.role === "tool" && h.content.includes("tool:math.evaluate") && h.content.includes("ok")), "tool result fed back");
      assert.ok(mock.lastRequest!.toolHistory?.some((h) => h.role === "tool" && h.content.includes("14")), "math result value present");
    } finally {
      await clean(root);
    }
  });

  it("C2. tools outside the allowlist are denied, not executed", async () => {
    const { system, root, mock } = await makePhase1System();
    try {
      mock.nextToolCalls = [{ id: "call_1", name: "shell.exec", arguments: { command: "rm -rf /" } }];
      const m = mission("t_c2");
      const result = await system.executor.execute(m, plan(m.taskId), { toolAllowlist: ["math.evaluate"] });
      assert.equal(result.state.status, "completed");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.ok(traces[0].errors.some((e) => e.includes("tool_denied:shell.exec")), "denied tool surfaced in trace");
      assert.ok(!traces[0].toolsUsed.includes("shell.exec"), "denied tool never executed");
    } finally {
      await clean(root);
    }
  });

  it("C3. a provider that never stops requesting tools hits the loop bound and fails the route", async () => {
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a", qualityScore: 0.95 });
    a.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> => ({
      success: true,
      content: "",
      providerId: "p-a",
      modelId: request.modelId,
      usage: { inputTokens: request.inputTokens, outputTokens: request.outputTokens, totalTokens: request.inputTokens + request.outputTokens, timestamp: nowIso(), source: "ESTIMATED" },
      latencyMs: 1,
      finishReason: "tool_calls",
      toolCalls: [{ id: "call_x", name: "math.evaluate", arguments: { expression: "1+1" } }],
    });
    const { executor, root } = await makeExecutor([a], [{ providerId: "p-a", taskTypes: ["simple"], allowedModels: ["model-a"], actions: ["api_call"], policyStatus: "ALLOWED" }]);
    try {
      const m = mission("t_c3");
      const result = await executor.execute(m, plan(m.taskId), { toolAllowlist: ["math.evaluate"] });
      assert.equal(result.state.status, "failed");
      assert.ok(result.state.failedNodeIds.includes("n1"));
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.ok(traces[0].errors.some((e) => e.includes("tool_loop_bound_exceeded")), "loop bound error surfaced in trace");
    } finally {
      await clean(root);
    }
  });

  it("C4. a tool name inside the allowlist but absent from the registry is reported unknown", async () => {
    const { system, root, mock } = await makePhase1System();
    try {
      mock.nextToolCalls = [{ id: "call_1", name: "shell.exec", arguments: { command: "id" } }];
      const m = mission("t_c4");
      const result = await system.executor.execute(m, plan(m.taskId), { toolAllowlist: ["shell.exec"] });
      assert.equal(result.state.status, "completed");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.ok(traces[0].errors.some((e) => e.includes("tool_unknown:shell.exec")), "unknown tool surfaced in trace");
    } finally {
      await clean(root);
    }
  });

  it("C5. safe built-in tools: math.evaluate, token count, schema rejection, redaction", async () => {
    const registry = createSafeToolRegistry();
    assert.equal((await registry.execute("math.evaluate", { expression: "2 + 3 * 4" }, "c1")).output, "14");
    assert.equal((await registry.execute("math.evaluate", { expression: "10 / 5 % 3" }, "c2")).output, "2");
    const divByZero = await registry.execute("math.evaluate", { expression: "1 / 0" }, "c3");
    assert.equal(divByZero.ok, false);
    assert.ok(divByZero.error!.includes("القسمة على صفر"));
    const invalid = await registry.execute("math.evaluate", {}, "c4");
    assert.equal(invalid.ok, false);
    assert.ok(invalid.error!.includes("schema_validation_failed"));
    const count = await registry.execute("text.token_count", { text: "hello world مرحبا" }, "c5");
    assert.equal(count.ok, true);
    assert.ok(Number(count.output) > 0, "token count is positive");
    const leaked = await registry.execute("math.evaluate", { expression: `3 + 4 ${SECRET}` }, "c6");
    assert.ok(!leaked.output.includes(SECRET), "tool output redacted");
    const formatted = formatToolResult({ toolCallId: "c7", name: "math.evaluate", ok: true, output: "14" });
    assert.ok(formatted.startsWith("tool:math.evaluate\nok\n"));
    assert.throws(() => registry.register({ name: "Bad Name", description: "d", argsSchema: { type: "object" } }, () => "x"), "invalid names rejected");
  });
});

// ===========================================================================
// D. Streaming — SSE parsing and executor integration
// ===========================================================================
describe("Phase 3.1 — D. streaming", () => {
  it("D1. preferStreaming completes via the provider stream path", async () => {
    const { system, root } = await makePhase1System();
    try {
      const m = mission("t_d1");
      const result = await system.executor.execute(m, plan(m.taskId), { preferStreaming: true });
      assert.equal(result.state.status, "completed");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.equal(traces[0].result, "success");
      assert.ok(traces[0].outputTokens >= 0);
    } finally {
      await clean(root);
    }
  });

  it("D2. SSE parser handles multi-line data, CRLF, comments and events", async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(": ping comment\r\n"));
        controller.enqueue(encoder.encode("event: message\r\ndata: {\"a\":\r\ndata: 1}\r\n\r\n"));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    const events = [];
    for await (const event of parseSseStream(body)) {
      events.push(event);
    }
    assert.equal(events.length, 2);
    assert.equal(events[0].event, "message");
    assert.equal(events[0].data, '{"a":\n1}');
    assert.equal(events[1].data, "[DONE]");
  });

  it("D3. when streaming fails, execution degrades to the same-route execute path", async () => {
    const { system, root, mock } = await makePhase1System();
    try {
      mock.failNext = true;
      const m = mission("t_d3");
      const result = await system.executor.execute(m, plan(m.taskId), { preferStreaming: true });
      assert.equal(result.state.status, "completed", "stream failure must not fail the task");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.equal(traces[0].result, "success", "completed via the execute fallback path");
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// E. Retry — same-route retries, distinct from fallback
// ===========================================================================
describe("Phase 3.1 — E. retry", () => {
  it("E1. opt-in retryPolicy retries retryable failures on the same route", async () => {
    let calls = 0;
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a", qualityScore: 0.95 });
    a.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> => {
      calls += 1;
      if (calls < 3) {
        return { success: false, content: "", providerId: "p-a", modelId: request.modelId, usage: emptyUsage(), latencyMs: 1, finishReason: "error", error: { code: "RATE_LIMIT", message: "slow down" } };
      }
      return { success: true, content: "finally", providerId: "p-a", modelId: request.modelId, usage: { inputTokens: request.inputTokens, outputTokens: request.outputTokens, totalTokens: request.inputTokens + request.outputTokens, timestamp: nowIso(), source: "ESTIMATED" }, latencyMs: 1, finishReason: "stop" };
    };
    const { executor, root } = await makeExecutor([a], [{ providerId: "p-a", taskTypes: ["simple"], allowedModels: ["model-a"], actions: ["api_call"], policyStatus: "ALLOWED" }]);
    try {
      const m = mission("t_e1");
      const result = await executor.execute(m, plan(m.taskId), {
        retryPolicy: { maxRetries: 3, baseDelayMs: 1, maxDelayMs: 5, jitterMs: 0 },
      });
      assert.equal(result.state.status, "completed");
      assert.equal(calls, 3, "two retries on the same route");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.equal(traces[0].retries, 2);
    } finally {
      await clean(root);
    }
  });

  it("E2. without a retryPolicy the same error moves straight to fallback (retry vs fallback distinction)", async () => {
    let aCalls = 0;
    const a = scriptedProvider({ providerId: "p-a", kind: "openai", modelId: "model-a", qualityScore: 0.95 });
    a.execute = async (request: CompletionRequest): Promise<ProviderExecutionResult> => {
      aCalls += 1;
      return { success: false, content: "", providerId: "p-a", modelId: request.modelId, usage: emptyUsage(), latencyMs: 1, finishReason: "error", error: { code: "RATE_LIMIT", message: "slow down" } };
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
      assert.equal(aCalls, 1, "no same-route retry without policy");
      assert.equal(result.state.routeHistory[0].modelId, "model-b", "fell back to B");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.equal(traces[0].retries, 1, "fallback counted as one retry hop");
    } finally {
      await clean(root);
    }
  });

  it("E3. backoff honors Retry-After and caps it", () => {
    const policy = { ...DEFAULT_RETRY_POLICY, jitterMs: 0 };
    assert.equal(backoffDelayMs(policy, 1, 5), 5000, "Retry-After takes priority");
    assert.equal(backoffDelayMs(policy, 9, 40), MAX_RETRY_AFTER_MS, "capped at 30s");
    assert.equal(backoffDelayMs(policy, 0, undefined), 500, "exponential without Retry-After");
    assert.equal(backoffDelayMs(policy, 1, undefined), 1000);
    assert.equal(backoffDelayMs(policy, 10, undefined), 5000, "capped by maxDelayMs");
  });
});
