/**
 * Phase 12 — Execution semantics & idempotency.
 *
 * Delivery-semantics contract (docs/phase-12-report.md):
 *  - every terminal path commits the authoritative state file BEFORE any
 *    side store write (blocked / no-route / node-failure / success): a crash
 *    can never leave audit, trace, memory or the failure ledger ahead of the
 *    state — F1 (executor.ts)
 *  - node execution is at-least-once: the window [provider accepted the
 *    request, state commit] can duplicate work on a manual re-run, and the
 *    write-ahead inFlight marker makes that window explicit and bounded
 *    (verified by tests/phase7_crash.test.ts — no re-test here)
 *  - a transport-level failure AFTER provider execution re-executes the same
 *    request on the same route (retry ambiguity): each retried attempt is a
 *    real, quota-consuming execution, bounded by maxRetries
 *  - deterministic bounds: same-route retries (maxRetries), fallback chain
 *    (candidate routes), recovery attempts (recoveryAttempts ≤
 *    MAX_RECOVERY_ATTEMPTS) and tool-loop iterations (MAX_TOOL_ITERATIONS)
 *    compose linearly and never loop infinitely
 *  - the shipped tool registry contains only deterministic, replay-safe tools
 *    (math.evaluate, text.token_count) — no network or side-effect surface —
 *    so tool replay after a crash is safe by construction
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createPhase1System } from "../src/core/system.ts";
import { createSafeToolRegistry } from "../src/core/tools.ts";
import { AuditTrail } from "../src/core/audit.ts";
import type { MissionBrief, WorkflowNode, WorkflowPlan } from "../src/core/types.ts";
import type { CompletionRequest, ProviderExecutionResult } from "../src/providers/types.ts";
import type { ToolCall } from "../src/core/tools.ts";
import type { RunTrace, TaskState } from "../src/core/types.ts";
import type { FailureRecord } from "../src/core/failureRecord.ts";

const RUN_SALT = Math.random().toString(36).slice(2, 8);
let ROOT_COUNTER = 0;

async function freshRoot(): Promise<string> {
  ROOT_COUNTER += 1;
  const root = join(tmpdir(), `aios_p12_${Date.now().toString(36)}_${RUN_SALT}_${ROOT_COUNTER}`);
  await mkdir(root, { recursive: true });
  return root;
}

function makeGate(): { promise: Promise<void>; release: () => void } {
  let release = (): void => {};
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

function nodeOf(nodeId: string, kind: WorkflowNode["kind"], requiresApproval = false): WorkflowNode {
  return {
    nodeId,
    kind,
    title: `node ${nodeId}`,
    status: "pending",
    dependsOn: [],
    assignedTo: "test_agent",
    expectedTokens: 100,
    verification: [],
    requiresApproval,
  };
}

function makePlan(mission: MissionBrief, nodes: WorkflowNode[]): WorkflowPlan {
  const now = new Date().toISOString();
  return { taskId: mission.taskId, planId: `plan_${mission.taskId}`, nodes, createdAt: now, updatedAt: now };
}

async function readDiskState(root: string, taskId: string): Promise<TaskState> {
  return JSON.parse(await readFile(join(root, taskId, "state.json"), "utf8")) as TaskState;
}

async function diskStateOrNull(root: string, taskId: string): Promise<TaskState | null> {
  try {
    return await readDiskState(root, taskId);
  } catch {
    return null;
  }
}

async function pollUntil(condition: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("pollUntil: timeout");
}

function zeroUsage(): ProviderExecutionResult["usage"] {
  return { inputTokens: 50, outputTokens: 50, totalTokens: 100, timestamp: new Date().toISOString(), source: "ESTIMATED" };
}

function failResult(providerId: string, modelId: string, code: string, message: string): ProviderExecutionResult {
  return {
    success: false,
    content: "",
    providerId,
    modelId,
    usage: zeroUsage(),
    latencyMs: 0,
    finishReason: "error",
    error: { code, message },
  };
}

function okResult(providerId: string, modelId: string, nodeId: string): ProviderExecutionResult {
  return {
    success: true,
    content: `Mock result for ${nodeId}`,
    providerId,
    modelId,
    usage: zeroUsage(),
    latencyMs: 0,
    finishReason: "stop",
  };
}

// ===========================================================================
// A. F1 regression — commit-first on every terminal path
// ===========================================================================
describe("Phase 12 — commit-first: side stores never run ahead of the state", () => {
  it("A1 blocked path: the blocked state commits before the blocked trace is written", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);

    const hangGate = makeGate();
    const realTrace = system.traceStore.record.bind(system.traceStore);
    system.traceStore.record = (trace: RunTrace) => {
      if (trace.result === "blocked") return hangGate.promise.then(() => realTrace(trace));
      return realTrace(trace);
    };

    const intake = system.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = makePlan(mission, [nodeOf("n1", "research", true)]);

    const run = system.executor.execute(mission, plan);
    // The blocked state must be committed while the trace write is still hung.
    await pollUntil(async () => {
      const disk = await diskStateOrNull(root, mission.taskId);
      return disk !== null && disk.status === "blocked" && disk.inFlight === null;
    });
    const committed = await readDiskState(root, mission.taskId);
    assert.equal(committed.status, "blocked", "state committed before the blocked trace");
    assert.equal(committed.inFlight, null, "write-ahead marker cleared in the committed state");
    assert.equal((committed.approvals as unknown[]).length, 1, "approval request recorded on the state");

    hangGate.release();
    const result = await run;
    assert.equal(result.state.status, "blocked");
    assert.equal(result.interrupted, false);
    assert.equal(await system.auditTrail.verify(mission.taskId), true);
  });

  it("A2 no-route path: the failed state commits before the dispatch failure record", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    for (const provider of system.providers) {
      provider.syncAccount({ ...provider.getAccount(), enabled: false });
    }

    const hangGate = makeGate();
    const realRecord = system.failureLedger.record.bind(system.failureLedger);
    system.failureLedger.record = (entry: Omit<FailureRecord, "recordId" | "timestamp">) => {
      if (entry.phase === "dispatch") return hangGate.promise.then(() => realRecord(entry));
      return realRecord(entry);
    };

    const intake = system.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = makePlan(mission, [nodeOf("n1", "research")]);

    const run = system.executor.execute(mission, plan);
    // The failed state must be committed while the ledger write is still hung,
    // and the ledger must still be empty on disk (commit-first ordering).
    await pollUntil(async () => {
      const disk = await diskStateOrNull(root, mission.taskId);
      const records = await system.failureLedger.read(mission.taskId);
      return disk !== null && disk.status === "failed" && disk.inFlight === null && records.length === 0;
    });
    const committed = await readDiskState(root, mission.taskId);
    assert.ok((committed.failedNodeIds as string[]).includes("n1"), "node failed in the committed state");

    hangGate.release();
    const result = await run;
    assert.equal(result.state.status, "failed");
    const records = await system.failureLedger.read(mission.taskId);
    assert.equal(records.length, 1);
    assert.equal(records[0].phase, "dispatch");
    assert.equal(records[0].code, "no_route");
  });

  it("A3 node-failure path: the failed state commits before the execution failure record", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    for (const provider of system.providers) {
      const original = provider.execute.bind(provider);
      provider.execute = (request: CompletionRequest) => {
        throw new Error(`provider_unavailable:${provider.providerId} sk-abc123456789012345`);
      };
    }

    const hangGate = makeGate();
    const realRecord = system.failureLedger.record.bind(system.failureLedger);
    system.failureLedger.record = (entry: Omit<FailureRecord, "recordId" | "timestamp">) => {
      if (entry.phase === "execution") return hangGate.promise.then(() => realRecord(entry));
      return realRecord(entry);
    };

    const intake = system.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = makePlan(mission, [nodeOf("n1", "research")]);

    const run = system.executor.execute(mission, plan);
    // Every route fails; the failed state commits BEFORE the ledger write.
    await pollUntil(async () => {
      const disk = await diskStateOrNull(root, mission.taskId);
      const records = await system.failureLedger.read(mission.taskId);
      return disk !== null && disk.status === "failed" && disk.inFlight === null && records.length === 0;
    });

    hangGate.release();
    const result = await run;
    assert.equal(result.state.status, "failed");
    const records = await system.failureLedger.read(mission.taskId);
    assert.equal(records.length, 1);
    assert.equal(records[0].phase, "execution");
    assert.equal(records[0].code, "execution_failed");
    assert.ok(records[0].message.includes("[REDACTED]"), "message redacted");
    assert.equal(records[0].message.includes("sk-abc123456789012345"), false);
  });
});

// ===========================================================================
// B. Deterministic provider-call bounds
// ===========================================================================
describe("Phase 12 — deterministic provider-call bounds", () => {
  it("B1 retry + fallback + recovery compose linearly: 12 calls, never infinite", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);

    // Deterministic scripted simulation (no real provider logic): per round of
    // 4 calls — 2 retryable PROVIDER_ERRORs, 1 non-retryable INVALID_REQUEST,
    // 1 success. Evaluation always FAILs (short mock content), so each of the
    // 3 rounds (initial + recoveryAttempts=2) is 4 calls = 12 total.
    let callIndex = 0;
    const callsByModel = new Map<string, number>();
    for (const provider of system.providers) {
      provider.execute = (request: CompletionRequest) => {
        callIndex += 1;
        callsByModel.set(request.modelId, (callsByModel.get(request.modelId) ?? 0) + 1);
        const step = (callIndex - 1) % 4;
        if (step === 0 || step === 1) {
          return failResult(provider.providerId, request.modelId, "PROVIDER_ERROR", "provider_unavailable:scripted");
        }
        if (step === 2) {
          return failResult(provider.providerId, request.modelId, "INVALID_REQUEST", "scripted_invalid_request");
        }
        return okResult(provider.providerId, request.modelId, request.nodeId);
      };
    }

    const intake = system.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = makePlan(mission, [nodeOf("n1", "research")]);
    const options = {
      evaluate: true,
      recoveryAttempts: 2,
      retryPolicy: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, jitterMs: 0 },
    };

    const result = await system.executor.execute(mission, plan, options);
    assert.equal(result.state.status, "failed");
    assert.equal(callIndex, 12, "deterministic: 3 rounds x 4 calls (retry x2, fallback, evaluation)");
    const perModel = [...callsByModel.values()].sort((a, b) => a - b);
    assert.deepEqual(perModel, [3, 9], "primary route 9 calls (3 rounds x 3), first fallback 3 calls");
    const routes = [...callsByModel.keys()].length;
    const bound = (1 + 2) * (1 + options.recoveryAttempts) * routes;
    assert.ok(callIndex <= bound, `call count ${callIndex} within composed bound ${bound}`);

    const records = await system.failureLedger.read(mission.taskId);
    assert.deepEqual(records.map((r) => r.phase).sort(), ["evaluation", "recovery", "recovery"]);
  });

  it("B2 retry ambiguity: a failure after provider execution re-executes the same request (at-least-once), each attempt consumes quota", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);

    // The provider REALLY executes (external work, quota consumed) and only
    // then reports a retryable transport failure — the classic ambiguity
    // window: the retried attempts are real executions of the same request.
    let executed = 0;
    const executedByProvider = new Map<string, number>();
    const executedByModel = new Map<string, number>();
    for (const provider of system.providers) {
      const original = provider.execute.bind(provider);
      provider.execute = (request: CompletionRequest) => {
        const before = provider.getAccount().quota!.rpmRemaining;
        const result = original(request);
        executed += 1;
        executedByProvider.set(provider.providerId, (executedByProvider.get(provider.providerId) ?? 0) + 1);
        executedByModel.set(request.modelId, (executedByModel.get(request.modelId) ?? 0) + 1);
        assert.ok(provider.getAccount().quota!.rpmRemaining < before, "execution consumed quota before failing");
        return failResult(provider.providerId, request.modelId, "NETWORK_ERROR", "network_error:scripted");
      };
    }

    const intake = system.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = makePlan(mission, [nodeOf("n1", "research")]);
    const options = { retryPolicy: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, jitterMs: 0 } };

    const result = await system.executor.execute(mission, plan, options);
    assert.equal(result.state.status, "failed");

    for (const [modelId, count] of executedByModel) {
      assert.equal(count, 1 + options.retryPolicy.maxRetries, `${modelId}: same-route re-execution bounded by maxRetries`);
    }
    assert.ok(executed >= 6, "every route in the fallback chain attempted");
    for (const provider of system.providers) {
      const quota = provider.getAccount().quota!;
      const providerCalls = executedByProvider.get(provider.providerId) ?? 0;
      assert.equal(quota.rpmRemaining, quota.rpmLimit - providerCalls, "each retried attempt consumed exactly one request");
    }

    const records = await system.failureLedger.read(mission.taskId);
    assert.equal(records.length, 1);
    assert.equal(records[0].phase, "execution");
    assert.equal(records[0].code, "execution_failed");
  });

  it("B3 tool loop is bounded by MAX_TOOL_ITERATIONS per route; registry ships no tools", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);

    const registry = createSafeToolRegistry();
    assert.deepEqual(registry.list().map((t) => t.name).sort(), ["math.evaluate", "text.token_count"], "the shipped registry is strictly deterministic — no network/side-effect tools");

    // Scripted: every provider call returns tool_calls for an UNREGISTERED
    // tool, so every iteration of the loop is consumed and the bound trips.
    const toolCalls: ToolCall[] = [{ id: "tool_1", name: "web.fetch", arguments: { url: "https://example.com" } }];
    const callsByModel = new Map<string, number>();
    for (const provider of system.providers) {
      provider.execute = (request: CompletionRequest) => {
        callsByModel.set(request.modelId, (callsByModel.get(request.modelId) ?? 0) + 1);
        return {
          success: true,
          content: "",
          providerId: provider.providerId,
          modelId: request.modelId,
          usage: zeroUsage(),
          latencyMs: 0,
          finishReason: "tool_calls",
          toolCalls,
        };
      };
    }

    const intake = system.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = makePlan(mission, [nodeOf("n1", "research")]);
    const options = { toolAllowlist: ["math.evaluate"] };

    const result = await system.executor.execute(mission, plan, options);
    assert.equal(result.state.status, "failed");
    for (const [modelId, count] of callsByModel) {
      assert.equal(count, 5, `${modelId}: iterations 0..4 (MAX_TOOL_ITERATIONS + 1) then bound`);
    }
    const records = await system.failureLedger.read(mission.taskId);
    assert.ok(records[0].message.includes("tool_loop_bound_exceeded"), "loop bound surfaced in the failure record");
  });
});

// ===========================================================================
// C. Torn-write checklist edges — sequence corruption must fail closed
// ===========================================================================
describe("Phase 12 — audit sequence corruption fails closed (torn-write checklist)", () => {
  it("C1 duplicated audit sequence numbers are corruption: verify false, append refuses", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const trail = new AuditTrail(root);
    for (let index = 0; index < 2; index += 1) {
      await trail.append({ level: "info", event: `e${index}`, taskId: "task_dup", nodeId: null });
    }
    const file = join(root, "task_dup.audit.jsonl");
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    await writeFile(file, `${lines[0]}\n${lines[0]}\n`, "utf8");
    assert.equal(await trail.verify("task_dup"), false, "duplicated sequence is corruption, never silently valid");
    const raw = await trail.readRaw("task_dup");
    assert.equal(raw.corrupted, true);
    await assert.rejects(
      () => trail.append({ level: "info", event: "after_corruption", taskId: "task_dup", nodeId: null }),
      /corrupt/u,
      "append fails closed after sequence corruption"
    );
  });

  it("C2 missing final record is a crash prefix (valid), while a mid-file sequence gap is corruption", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const trail = new AuditTrail(root);
    for (let index = 0; index < 3; index += 1) {
      await trail.append({ level: "info", event: `e${index}`, taskId: "task_gap", nodeId: null });
    }
    const file = join(root, "task_gap.audit.jsonl");
    const lines = (await readFile(file, "utf8")).trim().split("\n");

    // Crash before the final append: a valid prefix is never corruption —
    // this is the documented at-most-once gap for side stores.
    await writeFile(file, `${lines[0]}\n${lines[1]}\n`, "utf8");
    assert.equal(await trail.verify("task_gap"), true, "valid prefix (crash before append) stays verifiable");
    let raw = await trail.readRaw("task_gap");
    assert.equal(raw.corrupted, false);
    await trail.append({ level: "info", event: "e3_again", taskId: "task_gap", nodeId: null });
    assert.equal(await trail.verify("task_gap"), true, "append continues after the crash prefix");

    // A mid-file gap (record 2 removed, 3 kept) is corruption — a valid
    // previous state followed by an out-of-sequence tail is never accepted.
    await writeFile(file, `${lines[0]}\n${lines[2]}\n`, "utf8");
    assert.equal(await trail.verify("task_gap"), false, "mid-file sequence gap is corruption");
    raw = await trail.readRaw("task_gap");
    assert.equal(raw.corrupted, true);
    assert.equal(raw.crashTailDropped, 0, "a mid-file gap is never misclassified as a crash tail");
    await assert.rejects(
      () => trail.append({ level: "info", event: "after_gap", taskId: "task_gap", nodeId: null }),
      /corrupt/u,
      "append fails closed after the sequence gap"
    );
  });
});
