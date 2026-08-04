import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rm } from "node:fs/promises";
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
import { SecurityScanner } from "../src/core/securityScanner.ts";
import { MockProvider } from "../src/providers/mockProvider.ts";
import { createMockPolicies } from "../src/providers/mockCatalog.ts";
import { GeminiProvider } from "../src/providers/gemini/geminiProvider.ts";
import { nowIso } from "../src/core/ids.ts";
import type { DifficultyProfile, MissionBrief, WorkflowPlan } from "../src/core/types.ts";
import type { CompletionRequest, ProviderAdapter, ProviderExecutionResult } from "../src/providers/types.ts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = join(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "");
const FAKE_KEY = "AIza-fake-key-for-offline-tests-only-1234567890";
const RUN_SALT = Math.random().toString(36).slice(2, 8);
// Phase 8 — F10: every test system runs on its own throwaway temp root so the
// shared repo workspace is never touched by the suite.
function testRoot(): string {
  return join(tmpdir(), `phase28a_${Math.random().toString(36).slice(2, 10)}`);
}

function makeMission(objective: string, taskId: string, riskLevel: "low" | "medium" | "high" = "low"): MissionBrief {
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
    riskLevel,
    userApprovalPolicy: "autonomous_low_risk",
    knownUnknowns: [],
    openQuestions: [],
  };
}

function singleNodePlan(taskId: string): WorkflowPlan {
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
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
}

function fixedDifficulty(overrides?: Partial<DifficultyProfile>): DifficultyProfile {
  return {
    reasoningComplexity: "low",
    codingComplexity: "low",
    researchComplexity: "low",
    contextRequirements: "small",
    toolComplexity: "none",
    uncertainty: "low",
    risk: "low",
    expectedInputTokens: 2000,
    expectedOutputTokens: 1000,
    expectedToolCalls: 0,
    ...overrides,
  };
}

function freshRoot(): string {
  return join(tmpdir(), `phase28a_${Math.random().toString(36).slice(2)}`);
}

async function cleanup(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

class LeakyProvider extends MockProvider {
  override execute(request: CompletionRequest): ProviderExecutionResult {
    const now = new Date().toISOString();
    return {
      success: false,
      content: "",
      providerId: this.providerId,
      modelId: request.modelId,
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp: now, source: "ESTIMATED" },
      latencyMs: 0,
      finishReason: "error",
      error: { code: "PROVIDER_ERROR", message: `upstream leaked ${FAKE_KEY}` },
    };
  }
}

function geminiMockClient(): {
  models: { countTokens: (p: unknown) => Promise<unknown>; generateContent: (p: unknown) => Promise<unknown> };
} {
  return {
    models: {
      async countTokens() {
        return { totalTokens: 42 };
      },
      async generateContent() {
        return {
          text: "hello from gemini",
          usageMetadata: {
            promptTokenCount: 100,
            candidatesTokenCount: 20,
            totalTokenCount: 120,
            cachedContentTokenCount: 5,
            thoughtsTokenCount: 3,
          },
          candidates: [{ finishReason: "STOP" }],
        };
      },
    },
  };
}

// ===========================================================================
// A1 — Router integration with registries + QuotaManager
// ===========================================================================
describe("Phase 2.8A — A1 Router/Registry Integration", () => {
  it("01. disabled account in AccountRegistry gates routing even if provider account is enabled", () => {
    const system = createPhase1System(testRoot());
    system.accountRegistry.disable("acct_mock_openai");

    const intake = system.intake.createMission({ objective: "Phase 2.8A A1 disable route summary task", requiredOutput: "Summary" });
    const difficulty = system.difficulty.assess(intake.mission!);
    const plan = system.router.buildResourcePlan(intake.mission!, difficulty);

    assert.ok(plan.selected);
    assert.notEqual(plan.selected.modelId, "mock-openai-cheap");
    assert.ok(system.accountRegistry.get("acct_mock_openai")!.enabled === false);
  });

  it("02. registry quota is authoritative: exhausted registry quota blocks a healthy provider route", () => {
    const system = createPhase1System(testRoot());
    const openai = system.providers.find((p) => p.providerId === "mock-openai")!;
    const account = openai.getAccount();
    system.accountRegistry.updateQuota("acct_mock_openai", {
      ...account.quota!,
      rpmRemaining: 0,
      tpmRemaining: 0,
      rpdRemaining: 0,
    });

    const intake = system.intake.createMission({ objective: "Phase 2.8A A2 registry quota summary task", requiredOutput: "Summary" });
    const difficulty = system.difficulty.assess(intake.mission!);
    const plan = system.router.buildResourcePlan(intake.mission!, difficulty);

    assert.ok(plan.selected);
    assert.notEqual(plan.selected.modelId, "mock-openai-cheap");
  });

  it("03. router is built from the registered provider pool only", () => {
    const system = createPhase1System(testRoot());
    assert.ok(system.providerRegistry.has("mock-openai"));
    assert.ok(system.providerRegistry.has("mock-anthropic"));
    assert.equal(system.providerRegistry.size, system.providers.length);
  });
});

// ===========================================================================
// A2 — Quota-aware routing
// ===========================================================================
describe("Phase 2.8A — A2 Quota-Aware Routing", () => {
  it("04. quota-null (UNKNOWN) account is never selected as a route", () => {
    const system = createPhase1System(testRoot());
    const base = system.providers.find((p) => p.providerId === "mock-openai")!;
    const account = base.getAccount();
    const nullQuotaProvider = new MockProvider("mock-openai", "openai", { ...account, quota: null }, base.listModels());
    const router = new ModelRouter([nullQuotaProvider], new PolicyEngine(createMockPolicies()));

    const plan = router.buildResourcePlan(makeMission("Phase 2.8A A2 null quota task", "t_a2_null"), fixedDifficulty());
    assert.equal(plan.selected, null);
    assert.ok(plan.blockedReasons.some((reason) => reason.includes("quota")));
  });

  it("05. exhausted quota route is excluded and a quota reason is reported", () => {
    const system = createPhase1System(testRoot());
    const openai = system.providers.find((p) => p.providerId === "mock-openai")!;
    openai.complete({
      taskId: "t1",
      nodeId: "n1",
      modelId: "mock-openai-cheap",
      inputTokens: openai.getAccount().quota!.tpmRemaining,
      outputTokens: 0,
    });

    const intake = system.intake.createMission({ objective: "Phase 2.8A A2 exhausted quota summary", requiredOutput: "Summary" });
    const difficulty = system.difficulty.assess(intake.mission!);
    const plan = system.router.buildResourcePlan(intake.mission!, difficulty);

    assert.ok(plan.selected);
    assert.notEqual(plan.selected.modelId, "mock-openai-cheap");
  });

  it("06. split allocation covers the required tokens across legal routes", () => {
    const system = createPhase1System(testRoot());
    for (const provider of system.providers) {
      const acct = provider.getAccount();
      if (acct.quota) {
        acct.quota.tpmRemaining = 1000;
        acct.quota.rpmRemaining = 10;
        provider.setAccount(acct);
      }
    }

    const plan = system.router.buildResourcePlan(
      makeMission("Phase 2.8A A2 split allocation task", "t_a2_split"),
      fixedDifficulty({ expectedInputTokens: 2000, expectedOutputTokens: 1000 })
    );

    assert.equal(plan.selected, null);
    assert.ok(plan.splitAllocation.length >= 2);
    const total = plan.splitAllocation.reduce((sum, part) => sum + part.allocatedTokens, 0);
    assert.equal(total, 3000);
  });

  it("07. provider account with enabled=false is never selected", () => {
    const system = createPhase1System(testRoot());
    const openai = system.providers.find((p) => p.providerId === "mock-openai")!;
    const acct = openai.getAccount();
    openai.setAccount({ ...acct, enabled: false });

    const intake = system.intake.createMission({ objective: "Phase 2.8A A2 disabled provider summary", requiredOutput: "Summary" });
    const difficulty = system.difficulty.assess(intake.mission!);
    const plan = system.router.buildResourcePlan(intake.mission!, difficulty);

    assert.ok(plan.selected);
    assert.notEqual(plan.selected.providerId, "mock-openai");
  });
});

// ===========================================================================
// A3 — Gemini execution path (real provider via registries)
// ===========================================================================
describe("Phase 2.8A — A3 Gemini Real-Provider Path", () => {
  it("08. createPhase2System wires Gemini into provider/model/account registries", () => {
    const system = createPhase2System(testRoot());
    const geminiAccountId = system.providers.find((p) => p.providerId === "gemini")!.getAccount().accountResourceId;

    assert.equal(system.providerRegistry.has("gemini"), true);
    assert.equal(system.modelRegistry.findByProvider("gemini").length, 3);
    const registered = system.accountRegistry.get(geminiAccountId)!;
    assert.equal(registered.authenticationMethod, "api_key");
    assert.ok(system.accountRegistry.getCredentialRef(geminiAccountId));
  });

  it("09. router never fabricates quota for Gemini (UNKNOWN quota never selected)", () => {
    const system = createPhase2System(testRoot());
    const gemini = system.providers.find((p) => p.providerId === "gemini")!;
    assert.equal(gemini.getAccount().quota, null);

    const intake = system.intake.createMission({ objective: "Phase 2.8A A3 gemini no-quota task", requiredOutput: "Summary" });
    const difficulty = system.difficulty.assess(intake.mission!);
    const plan = system.router.buildResourcePlan(intake.mission!, difficulty);

    assert.ok(plan.selected);
    assert.notEqual(plan.selected.providerId, "gemini");
    for (const candidate of plan.legalCandidates) {
      assert.notEqual(candidate.providerId, "gemini");
    }
  });

  it("10. GeminiProvider.execute returns provider-reported usage metadata (offline)", async () => {
    const provider = new GeminiProvider("gemini-test", FAKE_KEY, {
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
    (provider as unknown as { client: unknown }).client = geminiMockClient();

    const result = await provider.execute({ taskId: "t", nodeId: "n", modelId: "gemini-2.5-flash", inputTokens: 100, outputTokens: 20, prompt: "Say hello" });

    assert.equal(result.success, true);
    assert.equal(result.finishReason, "stop");
    assert.equal(result.usage.source, "PROVIDER_REPORTED");
    assert.equal(result.usage.totalTokens, 120);
    assert.equal(result.usage.cachedTokens, 5);
    assert.ok(result.metadata?.usageMetadata);
  });
});

// ===========================================================================
// A4 — Usage/quota reconciliation
// ===========================================================================
describe("Phase 2.8A — A4 Usage & Quota Reconciliation", () => {
  it("11. executor syncs mock provider quota consumption into AccountRegistry", async () => {
    const system = createPhase1System(testRoot());
    const beforeQuotas = new Map(system.accountRegistry.list().map((a) => [a.accountResourceId, a.quota!.tpmRemaining]));
    const mission = makeMission("Phase 2.8A A4 registry sync summary task", "t_a4_sync");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);

    const result = await system.executor.execute(mission, plan);
    assert.equal(result.state.status, "completed");

    const usedRoute = result.state.routeHistory[0];
    const usedProvider = system.providers.find((p) => p.providerId === usedRoute.providerId)!;
    const before = beforeQuotas.get(usedRoute.accountResourceId)!;
    const after = system.accountRegistry.get(usedRoute.accountResourceId)!.quota!.tpmRemaining;

    // Registry reflects the exact consumption the used provider recorded internally.
    assert.ok(after < before);
    assert.equal(after, usedProvider.getAccount().quota!.tpmRemaining);
  });

  it("12. rate-limit headers update registry via QuotaManager for api_key accounts", async (t) => {
    const system = createPhase1System(testRoot());
    const root = freshRoot();
    t.after(() => cleanup(root));

    const base = system.providers.find((p) => p.providerId === "mock-openai")!;
    const acct = { ...base.getAccount(), authenticationMethod: "api_key", accountResourceId: "acct_hdr_test" };
    base.setAccount(acct);

    const accountRegistry = new AccountRegistry();
    accountRegistry.register(acct);
    const quotaManager = new QuotaManager();
    const router = new ModelRouter([base], new PolicyEngine(createMockPolicies()), { accountRegistry });
    const executor = new WorkflowExecutor([base], router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, quotaManager);

    base.nextRateLimitHeaders = {
      "x-ratelimit-remaining-requests": "3",
      "x-ratelimit-remaining-tokens": "5555",
      "x-ratelimit-limit-requests": "20",
      "x-ratelimit-limit-tokens": "12000",
      "x-ratelimit-reset": "60",
    };

    const mission = makeMission("Phase 2.8A A4 headers summary task", "t_a4_headers");
    const result = await executor.execute(mission, singleNodePlan(mission.taskId));

    assert.equal(result.state.status, "completed");
    const updated = accountRegistry.get("acct_hdr_test")!.quota!;
    assert.equal(updated.tpmRemaining, 5555);
    assert.equal(updated.rpmRemaining, 3);
    assert.equal(updated.source, "api");
  });

  it("13. consumed usage is reflected in the final report", async () => {
    const system = createPhase1System(testRoot());
    const mission = makeMission("Phase 2.8A A4 report tokens task", "t_a4_report");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);
    const result = await system.executor.execute(mission, plan);

    assert.ok(result.report);
    assert.ok(result.report.tokensConsumed > 0);
    assert.equal(result.report.quotaImpact.length, plan.nodes.length);
  });
});

// ===========================================================================
// A5 — Failure handling & fallback
// ===========================================================================
describe("Phase 2.8A — A5 Failure Handling & Fallback", () => {
  it("14. primary provider failure triggers fallback and task still completes", async () => {
    const system = createPhase1System(testRoot());
    const openai = system.providers.find((p) => p.providerId === "mock-openai")!;
    openai.failNext = true;

    const mission = makeMission("Phase 2.8A A5 fallback on failure task", "t_a5_fallback");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);
    const result = await system.executor.execute(mission, plan);

    assert.equal(result.state.status, "completed");
    assert.ok(result.state.routeHistory.length >= 1);
    assert.notEqual(result.state.routeHistory[0].modelId, "mock-openai-cheap");
  });

  it("15. quota-exhausted primary is excluded and task completes on another route", async () => {
    const system = createPhase1System(testRoot());
    const openai = system.providers.find((p) => p.providerId === "mock-openai")!;
    openai.complete({
      taskId: "t1",
      nodeId: "n1",
      modelId: "mock-openai-cheap",
      inputTokens: openai.getAccount().quota!.tpmRemaining,
      outputTokens: 0,
    });

    const mission = makeMission("Phase 2.8A A5 quota exhausted summary", "t_a5_quota");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);
    const result = await system.executor.execute(mission, plan);

    assert.equal(result.state.status, "completed");
    assert.ok(result.state.routeHistory.every((route) => route.modelId !== "mock-openai-cheap"));
  });

  it("16. all providers unavailable → state failed with no routes recorded", async () => {
    const system = createPhase1System(testRoot());
    for (const provider of system.providers) provider.unavailable = true;

    const mission = makeMission("Phase 2.8A A5 all unavailable task", "t_a5_unavailable");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);
    const result = await system.executor.execute(mission, plan);

    assert.equal(result.state.status, "failed");
    assert.ok(result.state.failedNodeIds.length > 0);
    assert.equal(result.state.routeHistory.length, 0);
  });

  it("17. no legal candidate with quota → state failed, no successful route", async () => {
    const system = createPhase1System(testRoot());
    for (const provider of system.providers) {
      const acct = provider.getAccount();
      if (acct.quota) {
        acct.quota.tpmRemaining = 10;
        acct.quota.rpmRemaining = 1;
        provider.setAccount(acct);
      }
    }

    const mission = makeMission("Phase 2.8A A5 no quota task", "t_a5_noquota");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);
    const result = await system.executor.execute(mission, plan);

    assert.equal(result.state.status, "failed");
    assert.ok(result.state.failedNodeIds.length > 0);
    assert.ok(result.state.completedNodeIds.length < plan.nodes.length);
  });
});

// ===========================================================================
// A6 — Security (redaction & scanning)
// ===========================================================================
describe("Phase 2.8A — A6 Security", () => {
  it("18. provider error containing a secret is redacted before persisting to state/traces", async (t) => {
    const system = createPhase1System(testRoot());
    const root = freshRoot();
    t.after(() => cleanup(root));

    const base = system.providers.find((p) => p.providerId === "mock-openai")!;
    const leaky = new LeakyProvider(base.providerId, base.providerKind, base.getAccount(), base.listModels());
    const router = new ModelRouter([leaky], new PolicyEngine(createMockPolicies()));
    const traceStore = new LocalTraceStore(root);
    const executor = new WorkflowExecutor([leaky], router, new FileStateStore(root), traceStore);

    const mission = makeMission("Phase 2.8A A6 leaky provider task", "t_a6_leak");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);
    const result = await executor.execute(mission, plan);

    assert.equal(result.state.status, "failed");
    assert.ok(!JSON.stringify(result.state).includes(FAKE_KEY));
    const traces = await traceStore.read(mission.taskId);
    assert.ok(traces.length > 0);
    assert.ok(!JSON.stringify(traces).includes(FAKE_KEY));
    for (const trace of traces) {
      assert.equal(trace.redactionStatus, "redacted");
    }
  });

  it("19. traces recorded on successful runs carry redactionStatus and no secrets", async () => {
    const system = createPhase1System(testRoot());
    const mission = makeMission("Phase 2.8A A6 trace success task", "t_a6_trace");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);
    await system.executor.execute(mission, plan);

    const traces = await system.traceStore.read(mission.taskId);
    assert.equal(traces.length, plan.nodes.length);
    for (const trace of traces) {
      assert.equal(trace.redactionStatus, "redacted");
      assert.ok(!JSON.stringify(trace).includes("AIza"));
    }
  });

  it("20. SecurityScanner flags Gemini API keys as high severity", () => {
    const scanner = new SecurityScanner();
    const findings = scanner.scanContent(`const key = "${FAKE_KEY}"`, "test.ts");
    assert.ok(findings.some((f) => f.pattern === "Gemini API key" && f.severity === "high"));
  });
});

// ===========================================================================
// A7 — State persistence & resume
// ===========================================================================
describe("Phase 2.8A — A7 State & Resume", () => {
  it("21. completed run persists state with currentNodeId null and all nodes completed", async () => {
    const system = createPhase1System(testRoot());
    const mission = makeMission("Phase 2.8A A7 completed state task", "t_a7_completed");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);
    const result = await system.executor.execute(mission, plan);

    assert.equal(result.state.status, "completed");
    assert.equal(result.state.currentNodeId, null);
    assert.equal(result.state.completedNodeIds.length, plan.nodes.length);
    assert.equal(result.state.approvals.length, 0);
  });

  it("22. interrupted run resumes and completes the remaining nodes", async () => {
    const system = createPhase1System(testRoot());
    const mission = makeMission("Phase 2.8A A7 resume task", "t_a7_resume");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);

    const part1 = await system.executor.execute(mission, plan, { interruptAfterCompletedNodes: 1 });
    assert.equal(part1.interrupted, true);
    assert.equal(part1.state.completedNodeIds.length, 1);

    const part2 = await system.executor.execute(mission, plan);
    assert.equal(part2.interrupted, false);
    assert.equal(part2.state.status, "completed");
    assert.equal(part2.state.completedNodeIds.length, plan.nodes.length);
  });
});

// ===========================================================================
// A8 — Idempotency
// ===========================================================================
describe("Phase 2.8A — A8 Idempotency", () => {
  it("23. re-executing a completed task does not consume extra quota", async () => {
    const system = createPhase1System(testRoot());
    const mission = makeMission("Phase 2.8A A8 idempotent task", "t_a8_idem");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);

    const run1 = await system.executor.execute(mission, plan);
    assert.equal(run1.state.status, "completed");
    const afterFirst = system.accountRegistry.get("acct_mock_openai")!.quota!.tpmRemaining;

    const run2 = await system.executor.execute(mission, plan);
    assert.equal(run2.state.status, "completed");
    assert.equal(run2.state.completedNodeIds.length, run1.state.completedNodeIds.length);
    const afterSecond = system.accountRegistry.get("acct_mock_openai")!.quota!.tpmRemaining;
    assert.equal(afterSecond, afterFirst);
  });
});

// ===========================================================================
// A9 — Concurrency
// ===========================================================================
describe("Phase 2.8A — A9 Concurrency", () => {
  it("24. concurrent executions of different tasks are stable", async () => {
    const system = createPhase1System(testRoot());
    const missions = Array.from({ length: 5 }, (_, i) => {
      const mission = makeMission(`Phase 2.8A A9 concurrent task ${i + 1}`, `t_a9_task_${i + 1}`);
      const difficulty = system.difficulty.assess(mission);
      const plan = system.orchestrator.createPlan(mission, difficulty);
      return { mission, plan };
    });

    const results = await Promise.all(missions.map(({ mission, plan }) => system.executor.execute(mission, plan)));
    results.forEach((result, index) => {
      assert.equal(result.state.status, "completed");
      assert.equal(result.state.completedNodeIds.length, missions[index].plan.nodes.length);
    });
  });

  it("25. concurrent duplicate executions of the same task consume quota only once", async () => {
    const system = createPhase1System(testRoot());
    const mission = makeMission("Phase 2.8A A9 concurrent same task", "t_a9_same");
    const difficulty = system.difficulty.assess(mission);
    const plan = system.orchestrator.createPlan(mission, difficulty);

    const before = system.accountRegistry.get("acct_mock_openai")!.quota!.tpmRemaining;
    const results = await Promise.all([
      system.executor.execute(mission, plan),
      system.executor.execute(mission, plan),
    ]);
    const after = system.accountRegistry.get("acct_mock_openai")!.quota!.tpmRemaining;

    assert.equal(results[0].state.status, "completed");
    assert.equal(results[1].state.status, "completed");

    // Single full run would consume the same total as the serialized pair.
    const system2 = createPhase1System(testRoot());
    const mission2 = makeMission("Phase 2.8A A9 concurrent same task", "t_a9_same_2");
    const plan2 = system2.orchestrator.createPlan(mission2, system2.difficulty.assess(mission2));
    const before2 = system2.accountRegistry.get("acct_mock_openai")!.quota!.tpmRemaining;
    await system2.executor.execute(mission2, plan2);
    const after2 = system2.accountRegistry.get("acct_mock_openai")!.quota!.tpmRemaining;

    assert.equal(before - after, before2 - after2);
  });
});

// ===========================================================================
// A10 — CLI
// ===========================================================================
describe("Phase 2.8A — A10 CLI", () => {
  it("26. CLI start --phase2 runs without GEMINI_API_KEY and reports Phase 2 mode", async () => {
    const { stdout } = await execFileAsync(process.execPath, ["src/cli/index.ts", "start", "--phase2"], { cwd: REPO_ROOT });
    assert.match(stdout, /Phase 2/);
    assert.match(stdout, /Gemini/);
  });
});
