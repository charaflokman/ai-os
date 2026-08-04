/**
 * Phase 7 — Execution reliability & crash recovery.
 *
 * Crash simulation without process killing: a "crash" is modeled by a
 * provider/side-store call that performs its observable effect (or never
 * returns) while the process is treated as dead — the run promise is
 * abandoned and a FRESH system instance re-runs the same task from the
 * persisted workspace, exactly like a manual re-run after a crash.
 *
 * Contract under test (docs/phase-7-plan.md):
 *  - completed nodes are never re-executed after a crash (state is the
 *    authoritative commit point; side stores never run ahead of it — F1)
 *  - the in-flight node is at-least-once: it may re-execute on a manual
 *    re-run, and that duplication is externally observable and bounded
 *  - crash identification: fresh marker = active, stale/absent = interrupted
 *  - failure records survive the crash (redacted); recovery is bounded and
 *    never infinite; quota consumption equals a clean run; effect failures
 *    degrade to durable warnings (flush save).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, rm, utimes } from "node:fs/promises";
import { createPhase1System } from "../src/core/system.ts";
import { interruptedTaskScan, ACTIVE_TASK_GRACE_MS } from "../src/core/workspace.ts";
import { LOCK_FILE_NAME } from "../src/core/taskLock.ts";
import type { MissionBrief, WorkflowNode, WorkflowPlan } from "../src/core/types.ts";
import type { CompletionRequest } from "../src/providers/types.ts";
import type { RunTrace } from "../src/core/types.ts";

const RUN_SALT = Math.random().toString(36).slice(2, 8);
let ROOT_COUNTER = 0;

async function freshRoot(): Promise<string> {
  ROOT_COUNTER += 1;
  const root = join(tmpdir(), `aios_p7_${Date.now().toString(36)}_${RUN_SALT}_${ROOT_COUNTER}`);
  await mkdir(root, { recursive: true });
  return root;
}

function makeGate(): { promise: Promise<void>; release: () => void } {
  let release = (): void => {};
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

function resolvedGate(): { promise: Promise<void>; release: () => void } {
  return { promise: Promise.resolve(), release: (): void => {} };
}

interface CrashBehavior {
  /** Replaced at "crash" time: new calls proceed, abandoned ones stay stuck. */
  gate: { promise: Promise<void>; release: () => void };
  /** Node whose next provider call is gated (crash simulation). */
  hangNode: string | null;
  /** Gated call index within the node (1-based); null disables. */
  hangNodeCall: { nodeId: string; callIndex: number } | null;
  /** Provider mode: "ok" succeeds; "fail" throws provider_unavailable. */
  mode: "ok" | "fail";
  /** Shared across system instances — external work counter (provider calls). */
  callsByNode: Map<string, number>;
}

function wrapProviders(system: ReturnType<typeof createPhase1System>, behavior: CrashBehavior): void {
  for (const provider of system.providers) {
    const original = provider.execute.bind(provider);
    provider.execute = (request: CompletionRequest) => {
      const count = (behavior.callsByNode.get(request.nodeId) ?? 0) + 1;
      behavior.callsByNode.set(request.nodeId, count);
      const spec = behavior.hangNodeCall;
      const shouldHang = behavior.hangNode === request.nodeId
        || (spec !== null && spec.nodeId === request.nodeId && count === spec.callIndex);
      const gate = shouldHang ? behavior.gate : resolvedGate();
      return gate.promise.then(() => {
        if (behavior.mode === "fail") {
          throw new Error(`provider_unavailable:${provider.providerId} sk-abc123456789012345`);
        }
        return original(request);
      });
    };
  }
}

function nodeOf(nodeId: string, kind: WorkflowNode["kind"]): WorkflowNode {
  return {
    nodeId,
    kind,
    title: `node ${nodeId}`,
    status: "pending",
    dependsOn: [],
    assignedTo: "test_agent",
    expectedTokens: 100,
    verification: [],
    requiresApproval: false,
  };
}

function makePlan(mission: MissionBrief, nodes: WorkflowNode[]): WorkflowPlan {
  const now = new Date().toISOString();
  return { taskId: mission.taskId, planId: `plan_${mission.taskId}`, nodes, createdAt: now, updatedAt: now };
}

function twoNodePlan(mission: MissionBrief): WorkflowPlan {
  return makePlan(mission, [nodeOf("n1", "research"), nodeOf("n2", "writing")]);
}

function oneNodePlan(mission: MissionBrief): WorkflowPlan {
  return makePlan(mission, [nodeOf("n1", "research")]);
}

async function readDiskState(root: string, taskId: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(root, taskId, "state.json"), "utf8")) as Record<string, unknown>;
}

async function diskStateOrNull(root: string, taskId: string): Promise<Record<string, unknown> | null> {
  try {
    return await readDiskState(root, taskId);
  } catch {
    return null;
  }
}

// Phase 13 — a crashed run leaves its execution lock held by the dead
// process. A manual re-run after the grace window resolves it as stale
// (the ACTIVE_TASK_GRACE_MS rule, same as interruptedTaskScan). Backdating
// the lock models that re-run: the next acquire overrides the stale
// residue instead of failing task_busy.
async function backdateLock(root: string, taskId: string): Promise<void> {
  const lockPath = join(root, taskId, LOCK_FILE_NAME);
  const past = new Date(Date.now() - ACTIVE_TASK_GRACE_MS - 60_000);
  await utimes(lockPath, past, past);
}

async function pollUntil(condition: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("pollUntil: timeout");
}

function freshBehavior(): CrashBehavior {
  return { gate: makeGate(), hangNode: null, hangNodeCall: null, mode: "ok", callsByNode: new Map() };
}

// ===========================================================================
// Crash mid-provider — restart semantics
// ===========================================================================
describe("Phase 7 — crash mid-provider (restart semantics)", () => {
  it("completed nodes are never re-executed; the in-flight node runs at-least-once", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const behavior = freshBehavior();
    behavior.hangNode = "n2";

    const system1 = createPhase1System(root);
    wrapProviders(system1, behavior);
    const intake = system1.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = twoNodePlan(mission);

    // Run 1: n1 completes and commits; n2's provider call is gated → crash.
    const run1 = system1.executor.execute(mission, plan);
    await pollUntil(async () => (behavior.callsByNode.get("n2") ?? 0) === 1);
    assert.equal(behavior.callsByNode.get("n1"), 1, "n1 executed exactly once in run 1");
    const marker = await readDiskState(root, mission.taskId);
    assert.equal((marker.inFlight as { nodeId: string }).nodeId, "n2", "write-ahead marker precedes the gated call");

    // Crash: abandon run 1, let future calls through.
    behavior.gate = resolvedGate();
    behavior.hangNode = null;

    const scanAfterCrash = await interruptedTaskScan(root);
    assert.ok(scanAfterCrash.active.some((info) => info.name === mission.taskId), "fresh marker = active right after the crash");
    assert.equal(scanAfterCrash.interrupted.some((info) => info.name === mission.taskId), false);

    // Run 2: fresh process, same persisted workspace.
    await backdateLock(root, mission.taskId);
    const system2 = createPhase1System(root);
    wrapProviders(system2, behavior);
    const run2 = await system2.executor.execute(mission, plan);

    assert.equal(run2.state.status, "completed");
    assert.deepEqual(run2.state.completedNodeIds, ["n1", "n2"]);
    assert.equal(behavior.callsByNode.get("n1"), 1, "completed node must NOT be re-executed after restart");
    assert.equal(behavior.callsByNode.get("n2"), 2, "in-flight node re-executes exactly once (at-least-once, documented)");
    assert.equal(run2.state.inFlight, null);

    const disk = await readDiskState(root, mission.taskId);
    assert.equal(disk.status, "completed");
    assert.equal(disk.inFlight, null);

    const scanAfter = await interruptedTaskScan(root);
    assert.equal(scanAfter.active.length, 0);
    assert.equal(scanAfter.interrupted.length, 0);
    assert.equal(await system2.auditTrail.verify(mission.taskId), true, "audit hash chain intact across the crash");
  });
});

// ===========================================================================
// Crash during side effects (after the state commit) — F1 regression
// ===========================================================================
describe("Phase 7 — crash after commit, before side effects (F1)", () => {
  it("restart skips the committed node: side stores never run ahead of the state", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const behavior = freshBehavior();

    const system1 = createPhase1System(root);
    wrapProviders(system1, behavior);
    const hangGate = makeGate();
    const realRecord = system1.traceStore.record.bind(system1.traceStore);
    system1.traceStore.record = (trace: RunTrace) => {
      if (trace.nodeId === "n1" && trace.result === "success") {
        return hangGate.promise.then(() => realRecord(trace));
      }
      return realRecord(trace);
    };
    const intake = system1.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = twoNodePlan(mission);

    const run1 = system1.executor.execute(mission, plan);
    // The state commit for n1 happens BEFORE its success trace is recorded.
    await pollUntil(async () => {
      const disk = await diskStateOrNull(root, mission.taskId);
      return disk !== null && (disk.completedNodeIds as string[]).includes("n1") && disk.inFlight === null;
    });
    const committedBeforeHang = await readDiskState(root, mission.taskId);
    assert.deepEqual(committedBeforeHang.completedNodeIds, ["n1"], "node committed before the side store wrote");

    // Crash: the success-trace write never resolves; run 1 abandoned.
    const scanAfterCrash = await interruptedTaskScan(root);
    assert.ok(scanAfterCrash.interrupted.some((info) => info.name === mission.taskId), "running + no marker = interrupted (crash signature)");

    await backdateLock(root, mission.taskId);
    const system2 = createPhase1System(root);
    wrapProviders(system2, behavior);
    const run2 = await system2.executor.execute(mission, plan);

    assert.equal(run2.state.status, "completed");
    assert.equal(behavior.callsByNode.get("n1"), 1, "F1: committed node is NOT re-executed even though its trace was never written");
    assert.equal(behavior.callsByNode.get("n2"), 1);
    assert.deepEqual(run2.state.completedNodeIds, ["n1", "n2"]);
    assert.equal(await system2.auditTrail.verify(mission.taskId), true, "audit chain stays verifiable after the crash tail");
  });
});

// ===========================================================================
// Crash in the failure path — failure records survive; restart recovers
// ===========================================================================
describe("Phase 7 — crash in the failure path", () => {
  it("failure records survive the crash (redacted); restart recovers the node", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const behavior = freshBehavior();
    behavior.mode = "fail";

    const system1 = createPhase1System(root);
    wrapProviders(system1, behavior);
    const hangGate = makeGate();
    const realRecord = system1.traceStore.record.bind(system1.traceStore);
    system1.traceStore.record = (trace: RunTrace) => {
      if (trace.nodeId === "n1" && trace.result === "failure") {
        return hangGate.promise.then(() => realRecord(trace));
      }
      return realRecord(trace);
    };
    const intake = system1.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = twoNodePlan(mission);

    const run1 = system1.executor.execute(mission, plan);
    // Commit-first (Phase 12): the failed state commits BEFORE the failure
    // ledger write, which lands before the hung failure trace.
    await pollUntil(async () => {
      const records = await system1.failureLedger.read(mission.taskId);
      if (records.length < 1) return false;
      const disk = await diskStateOrNull(root, mission.taskId);
      return disk !== null && disk.status === "failed" && disk.inFlight === null;
    });

    // Crash: failure trace never resolves; run 1 abandoned.
    behavior.mode = "ok";
    await backdateLock(root, mission.taskId);
    const system2 = createPhase1System(root);
    wrapProviders(system2, behavior);
    const run2 = await system2.executor.execute(mission, plan);

    assert.equal(run2.state.status, "completed");
    assert.deepEqual(run2.state.completedNodeIds, ["n1", "n2"]);
    assert.ok((behavior.callsByNode.get("n1") ?? 0) >= 2, "n1 re-executed after the failed run");

    const records = await system2.failureLedger.read(mission.taskId);
    assert.ok(records.length >= 1, "failure record survived the crash");
    const failure = records[0];
    assert.equal(failure.phase, "execution");
    assert.equal(failure.code, "execution_failed");
    assert.ok(failure.message.includes("[REDACTED]"), "ledger message redacted");
    assert.equal(failure.message.includes("sk-abc123456789012345"), false, "raw secret never persisted");
  });
});

// ===========================================================================
// Crash during recovery — bounded, ledger accumulates, never infinite
// ===========================================================================
describe("Phase 7 — crash during evaluation recovery", () => {
  it("restart re-attempts boundedly; recovery records accumulate; no infinite loop", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const behavior = freshBehavior();
    behavior.hangNodeCall = { nodeId: "n1", callIndex: 2 };

    const system1 = createPhase1System(root);
    wrapProviders(system1, behavior);
    const intake = system1.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = oneNodePlan(mission);
    const options = { evaluate: true, recoveryAttempts: 1 };

    // Mock content ("Mock result for n1") is < 20 chars → evaluation always FAILs.
    const run1 = system1.executor.execute(mission, plan, options);
    await pollUntil(async () => {
      const records = await system1.failureLedger.read(mission.taskId);
      return records.length >= 1 && (behavior.callsByNode.get("n1") ?? 0) === 2;
    });

    // Crash during the recovery re-run; run 1 abandoned.
    behavior.hangNodeCall = null;
    behavior.gate = resolvedGate();
    await backdateLock(root, mission.taskId);
    const system2 = createPhase1System(root);
    wrapProviders(system2, behavior);
    const run2 = await system2.executor.execute(mission, plan, options);

    assert.equal(run2.state.status, "failed");
    assert.equal(behavior.callsByNode.get("n1"), 4, "bounded: 2 calls run 1 + 2 calls run 2 (1 recovery each), no infinite loop");
    const records = await system2.failureLedger.read(mission.taskId);
    assert.equal(records.length, 3, "recovery + evaluation records accumulate across the crash");
    const phases = records.map((r) => r.phase);
    assert.ok(phases.includes("recovery") && phases.includes("evaluation"));

    const disk = await readDiskState(root, mission.taskId);
    assert.equal(disk.status, "failed");
    assert.equal(disk.inFlight, null);
    const scan = await interruptedTaskScan(root);
    assert.equal(scan.interrupted.length, 0);
    assert.equal(scan.active.length, 0);
  });
});

// ===========================================================================
// Quota consistency across a crash — one decrement per executed call
// ===========================================================================
describe("Phase 7 — quota consistency across a crash", () => {
  it("each executed call consumes quota exactly once; no double-counting from the crash", async (t) => {
    const crashRoot = await freshRoot();
    const cleanRoot = await freshRoot();
    t.after(() => rm(crashRoot, { recursive: true, force: true }));
    t.after(() => rm(cleanRoot, { recursive: true, force: true }));

    // --- Crash side ---
    const behavior = freshBehavior();
    behavior.hangNode = "n2";
    const system1 = createPhase1System(crashRoot);
    wrapProviders(system1, behavior);
    const intake = system1.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = twoNodePlan(mission);
    const run1 = system1.executor.execute(mission, plan);
    await pollUntil(async () => (behavior.callsByNode.get("n2") ?? 0) === 1);
    behavior.gate = resolvedGate();
    behavior.hangNode = null;
    await backdateLock(crashRoot, mission.taskId);
    const system2 = createPhase1System(crashRoot);
    wrapProviders(system2, behavior);
    const crashRun = await system2.executor.execute(mission, plan);
    assert.equal(crashRun.state.status, "completed");

    // --- Clean side (same mission, same plan, uninterrupted) ---
    const cleanSystem = createPhase1System(cleanRoot);
    wrapProviders(cleanSystem, freshBehavior());
    const cleanRun = await cleanSystem.executor.execute(mission, plan);
    assert.equal(cleanRun.state.status, "completed");

    // Same deterministic route on both sides.
    const accountId = crashRun.state.routeHistory[0].accountResourceId;
    assert.equal(cleanRun.state.routeHistory[0].accountResourceId, accountId, "identical deterministic routing");
    const providerQuota = (system: ReturnType<typeof createPhase1System>) =>
      system.providers
        .find((provider) => provider.getAccount().accountResourceId === accountId)!
        .getAccount().quota!;

    // Exactly one request consumed per process that executed a call:
    const run1Quota = providerQuota(system1); // consumed n1 only (n2 crashed before executing)
    const run2Quota = providerQuota(system2); // consumed n2 only (n1 skipped as completed)
    const cleanQuota = providerQuota(cleanSystem); // consumed n1 + n2
    assert.equal(run1Quota.rpmRemaining, run1Quota.rpmLimit - 1, "run 1: exactly one request consumed");
    assert.equal(run2Quota.rpmRemaining, run2Quota.rpmLimit - 1, "run 2: exactly one request consumed");
    assert.equal(cleanQuota.rpmRemaining, cleanQuota.rpmLimit - 2, "clean run: exactly two requests consumed");
    assert.ok(run2Quota.tpmRemaining < run2Quota.tpmLimit, "tokens consumed for the re-executed node");
  });
});

// ===========================================================================
// Multiple broken side stores — all warnings durable (F1 flush save)
// ===========================================================================
describe("Phase 7 — side-store failures degrade to durable warnings", () => {
  it("audit + memory + trace breaks produce warnings that survive on disk", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    const intake = system.intake.createMission({ objective: "Summarize the crash recovery design" });
    const mission = intake.mission!;
    const plan = twoNodePlan(mission);

    // Break all three side stores: a directory where the file must go.
    await mkdir(join(root, `${mission.taskId}.audit.jsonl`), { recursive: true });
    await mkdir(join(root, `${mission.taskId}.memory.json`), { recursive: true });
    await mkdir(join(root, mission.taskId, "traces", "trace.jsonl"), { recursive: true });

    const result = await system.executor.execute(mission, plan);
    assert.equal(result.state.status, "completed", "broken side stores never block the outcome");
    assert.equal(result.state.warnings.length, 10, "one warning per failing store write (6 audit + 2 memory + 2 trace)");

    const byPrefix = new Map<string, number>();
    for (const warning of result.state.warnings) {
      const prefix = warning.split(":")[0];
      byPrefix.set(prefix, (byPrefix.get(prefix) ?? 0) + 1);
    }
    assert.deepEqual([...byPrefix.keys()].sort(), ["audit", "memory", "trace"]);
    assert.equal(byPrefix.get("audit"), 6, "mission_started + 2x node_started + 2x node_completed + task_completed");
    assert.equal(byPrefix.get("memory"), 2);
    assert.equal(byPrefix.get("trace"), 2);

    const disk = await readDiskState(root, mission.taskId);
    assert.deepEqual(disk.warnings, result.state.warnings, "flush save persisted every warning");
  });
});
