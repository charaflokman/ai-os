/**
 * Phase 13 — cross-process concurrency (window P).
 *
 * The in-memory gate serializes execute() within one process; the file lock
 * (src/core/taskLock.ts) extends single-flight across processes. Contract:
 *  - a second PROCESS on the same task fails fast with task_busy while a
 *    live run holds a fresh lock — a live run is never silently overridden
 *  - a stale lock (ACTIVE_TASK_GRACE_MS, the same window interruptedTaskScan
 *    uses) is the crash residue of a dead run and is overridden once, with
 *    the documented at-least-once duplication of a manual re-run
 *  - a live run refreshes its lock with a heartbeat so long provider calls
 *    never make the lock look stale
 *  - the lock is released on every terminal path (completed, failed,
 *    interrupted); different tasks never contend
 *  - re-running a completed task is stable: no new provider calls, no
 *    committed-state change
 *
 * Tests P1-P6 below; crash simulation follows the phase 7 pattern (a hung
 * provider call models a dead process; backdating the lock models a re-run
 * after the grace window).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { createPhase1System } from "../src/core/system.ts";
import { TaskLock, LOCK_FILE_NAME } from "../src/core/taskLock.ts";
import type { MissionBrief, WorkflowNode, WorkflowPlan } from "../src/core/types.ts";
import type { CompletionRequest } from "../src/providers/types.ts";

const RUN_SALT = Math.random().toString(36).slice(2, 8);
let ROOT_COUNTER = 0;

async function freshRoot(): Promise<string> {
  ROOT_COUNTER += 1;
  const root = join(tmpdir(), `aios_p13_${Date.now().toString(36)}_${RUN_SALT}_${ROOT_COUNTER}`);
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface Behavior {
  gate: { promise: Promise<void>; release: () => void };
  hangNode: string | null;
  mode: "ok" | "fail";
  callsByNode: Map<string, number>;
}

function freshBehavior(): Behavior {
  return { gate: makeGate(), hangNode: null, mode: "ok", callsByNode: new Map() };
}

function wrapProviders(system: ReturnType<typeof createPhase1System>, behavior: Behavior): void {
  for (const provider of system.providers) {
    const original = provider.execute.bind(provider);
    provider.execute = (request: CompletionRequest) => {
      const count = (behavior.callsByNode.get(request.nodeId) ?? 0) + 1;
      behavior.callsByNode.set(request.nodeId, count);
      const gate = behavior.hangNode === request.nodeId ? behavior.gate : resolvedGate();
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

function twoNodePlan(mission: MissionBrief, prefix = "n"): WorkflowPlan {
  return makePlan(mission, [nodeOf(`${prefix}1`, "research"), nodeOf(`${prefix}2`, "writing")]);
}

async function pollUntil(condition: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(15);
  }
  throw new Error("pollUntil: timeout");
}

async function traceLineCount(root: string, taskId: string): Promise<number> {
  const content = await readFile(join(root, taskId, "traces", "trace.jsonl"), "utf8");
  return content.split("\n").filter((line) => line.length > 0).length;
}

// ===========================================================================
// P1 — second process rejected; crash re-run succeeds after the grace window
// ===========================================================================
describe("Phase 13 — P1 cross-process single-flight", () => {
  it("a second process executing the same task fails fast with task_busy; the crash re-run overrides the stale lock", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const behavior = freshBehavior();
    behavior.hangNode = "n1";

    const system1 = createPhase1System(root);
    wrapProviders(system1, behavior);
    const intake = system1.intake.createMission({ objective: "Summarize the concurrency design" });
    const mission = intake.mission!;
    const plan = twoNodePlan(mission);

    const run1 = system1.executor.execute(mission, plan);
    await pollUntil(async () => (behavior.callsByNode.get("n1") ?? 0) === 1);
    assert.equal((await new TaskLock(root).describe(mission.taskId)).held, true, "live run holds the file lock");

    // A fresh system instance = a second process over the same workspace.
    const system2 = createPhase1System(root);
    wrapProviders(system2, behavior);
    await assert.rejects(
      system2.executor.execute(mission, plan),
      (error: unknown) => (error as { code?: string }).code === "task_busy",
      "a live run is never silently overridden"
    );
    assert.equal(behavior.callsByNode.get("n1"), 1, "the rejected run made zero provider calls");

    // Crash: abandon run 1; the re-run models a manual re-run after the
    // grace window, so the stale lock is overridden.
    behavior.gate = resolvedGate();
    behavior.hangNode = null;
    await backdateLock(root, mission.taskId);
    const system3 = createPhase1System(root);
    wrapProviders(system3, behavior);
    const run2 = await system3.executor.execute(mission, plan);

    assert.equal(run2.state.status, "completed");
    assert.deepEqual(run2.state.completedNodeIds, ["n1", "n2"]);
    assert.equal(behavior.callsByNode.get("n1"), 2, "the in-flight node re-executes at-least-once after the crash");
    assert.equal(behavior.callsByNode.get("n2"), 1);
    assert.equal((await new TaskLock(root).describe(mission.taskId)).held, false, "lock released after completion");
  });
});

// ===========================================================================
// P2 — lock lifecycle: stale override, fresh rejection, re-acquire
// ===========================================================================
describe("Phase 13 — P2 lock lifecycle", () => {
  it("a stale lock (grace expired) is overridden once with a fresh owner", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const lock = new TaskLock(root, 100);
    await mkdir(join(root, "taskA"), { recursive: true });
    const lockPath = join(root, "taskA", LOCK_FILE_NAME);
    await writeFile(lockPath, JSON.stringify({ pid: 999, taskId: "taskA", startedAt: new Date().toISOString() }));
    await utimes(lockPath, new Date(Date.now() - 5_000), new Date(Date.now() - 5_000));

    const before = await lock.describe("taskA");
    assert.equal(before.held, true);
    assert.equal(before.stale, true, "older than the grace window = stale");

    const handle = await lock.acquire("taskA");
    const after = await lock.describe("taskA");
    assert.equal(after.stale, false);
    assert.equal(after.owner?.pid, process.pid, "override installed a fresh owner");
    await handle.release();
    assert.equal((await lock.describe("taskA")).held, false, "release removes the lock");
  });

  it("a fresh lock rejects the second acquirer with task_busy; release enables re-acquire", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const lock = new TaskLock(root);
    const first = await lock.acquire("taskA");
    await assert.rejects(
      lock.acquire("taskA"),
      (error: unknown) => (error as { code?: string }).code === "task_busy"
    );
    await first.release();
    const again = await lock.acquire("taskA");
    await again.release();
  });
});

// ===========================================================================
// P3 — release on every terminal path
// ===========================================================================
describe("Phase 13 — P3 release on terminal paths", () => {
  it("the lock is released after a failed run and after a completed re-run", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const behavior = freshBehavior();
    behavior.mode = "fail";
    const system = createPhase1System(root);
    wrapProviders(system, behavior);
    const intake = system.intake.createMission({ objective: "Summarize the concurrency design" });
    const mission = intake.mission!;
    const plan = twoNodePlan(mission);
    const lock = new TaskLock(root);

    const failed = await system.executor.execute(mission, plan);
    assert.equal(failed.state.status, "failed");
    assert.equal((await lock.describe(mission.taskId)).held, false, "lock released after failure");

    behavior.mode = "ok";
    const retried = await system.executor.execute(mission, plan);
    assert.equal(retried.state.status, "completed");
    assert.equal((await lock.describe(mission.taskId)).held, false, "lock released after completion");
  });
});

// ===========================================================================
// P4 — parallel different-task isolation across processes
// ===========================================================================
describe("Phase 13 — P4 parallel isolation", () => {
  it("a second process completes a different task while the first is gated", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const behavior = freshBehavior();
    behavior.hangNode = "p4a1";

    const systemA = createPhase1System(root);
    wrapProviders(systemA, behavior);
    const intakeA = systemA.intake.createMission({ objective: "Summarize the concurrency design A" });
    const missionA = intakeA.mission!;
    const planA = twoNodePlan(missionA, "p4a");

    const systemB = createPhase1System(root);
    wrapProviders(systemB, behavior);
    const intakeB = systemB.intake.createMission({ objective: "Summarize the concurrency design B" });
    const missionB = intakeB.mission!;
    const planB = twoNodePlan(missionB, "p4b");

    const runA = systemA.executor.execute(missionA, planA);
    await pollUntil(async () => (behavior.callsByNode.get("p4a1") ?? 0) === 1);

    const runB = await systemB.executor.execute(missionB, planB);
    assert.equal(runB.state.status, "completed", "the other task completes while task A is still gated");
    assert.equal((await new TaskLock(root).describe(missionB.taskId)).held, false);

    behavior.hangNode = null;
    behavior.gate.release(); // resolve the ORIGINAL gate: run A's gated call proceeds
    const resultA = await runA;
    assert.equal(resultA.state.status, "completed");
    assert.equal((await new TaskLock(root).describe(missionA.taskId)).held, false);
  });
});

// ===========================================================================
// P5 — heartbeat keeps a live lock fresh beyond the grace window
// ===========================================================================
describe("Phase 13 — P5 heartbeat freshness", () => {
  it("a touched lock never looks stale, so a live run is never overridden", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const lock = new TaskLock(root, 150);
    const holder = await lock.acquire("taskA");
    for (let i = 0; i < 8; i++) {
      await sleep(60);
      await holder.touch();
    }
    assert.equal((await lock.describe("taskA")).stale, false, "heartbeat refresh defeats the grace window");
    await assert.rejects(
      lock.acquire("taskA"),
      (error: unknown) => (error as { code?: string }).code === "task_busy",
      "a live (heartbeat-refreshed) lock is not overridden"
    );
    await holder.release();
  });
});

// ===========================================================================
// P6 — re-running a completed task is stable
// ===========================================================================
describe("Phase 13 — P6 stable re-run", () => {
  it("re-running a completed task makes no new provider calls and keeps the committed state", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    const intake = system.intake.createMission({ objective: "Summarize the concurrency design" });
    const mission = intake.mission!;
    const plan = twoNodePlan(mission);

    const first = await system.executor.execute(mission, plan);
    assert.equal(first.state.status, "completed");
    const tracesAfterFirst = await traceLineCount(root, mission.taskId);
    assert.ok(tracesAfterFirst >= 2, "run 1 recorded per-node traces");

    const secondSystem = createPhase1System(root);
    const second = await secondSystem.executor.execute(mission, plan);
    assert.equal(second.state.status, "completed");
    assert.deepEqual(second.state.completedNodeIds, first.state.completedNodeIds, "committed state unchanged by the re-run");
    assert.equal(await traceLineCount(root, mission.taskId), tracesAfterFirst, "the re-run made no new provider calls");
    assert.equal(await secondSystem.auditTrail.verify(mission.taskId), true, "audit chain still verifiable after the re-run");
    assert.equal((await new TaskLock(root).describe(mission.taskId)).held, false);
  });
});

// A crashed run leaves its lock held; the re-run after the grace window
// resolves it as stale. Backdating models that re-run.
async function backdateLock(root: string, taskId: string): Promise<void> {
  const lockPath = join(root, taskId, LOCK_FILE_NAME);
  const past = new Date(Date.now() - 11 * 60_000);
  await utimes(lockPath, past, past);
}
