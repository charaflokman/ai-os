/**
 * Phase 6 — Durable state & persistence. Verifies the contract in
 * docs/phase-6-plan.md:
 *  - AC1 atomic single-file writes (temp + fsync + rename, no torn files)
 *  - AC2 audit crash-tail salvage vs. hard corruption (fail closed)
 *  - AC3 write-ahead inFlight marker before provider calls; cleared on every
 *       terminal path; crash debris identified, never auto-resumed silently
 *  - AC4 interruptedTaskScan separates crashed from actively-running tasks
 *  - AC5 clean never removes active tasks; orphaned atomic tmp files cleaned
 *  - AC6 manifest migration: atomic, idempotent, never rewrites source state
 *  - AC7 full restart reload: state/audit/memory survive process recreation
 *  - AC8 parallel appends/records stay serialized, complete and verifiable
 *  - AC9 UNKNOWN quota preserved; credentials never persist to disk
 *  - storage-effect failure degrades to warnings; state remains the commit point
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendFile, mkdir, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { writeJsonAtomic, readJsonStrict } from "../src/core/atomicStore.ts";
import { FileStateStore } from "../src/core/state.ts";
import { AuditTrail } from "../src/core/audit.ts";
import { SessionMemory } from "../src/core/sessionMemory.ts";
import { FailureLedger } from "../src/core/failureRecord.ts";
import { interruptedTaskScan, cleanStaleTasks, ORPHAN_TMP_MAX_AGE_MS } from "../src/core/workspace.ts";
import { upgradeWorkspace, readManifest, CURRENT_FORMAT_VERSION } from "../src/core/manifest.ts";
import { createPhase1System, createPhase2System } from "../src/core/system.ts";
import { consumeQuota } from "../src/core/quota.ts";
import type { AccountResource } from "../src/core/types.ts";
import type { CompletionRequest } from "../src/providers/types.ts";

const RUN_SALT = Math.random().toString(36).slice(2, 8);

async function freshRoot(): Promise<string> {
  const root = join(tmpdir(), `aios_p6_${Date.now().toString(36)}_${RUN_SALT}`);
  await mkdir(root, { recursive: true });
  return root;
}

async function writeState(root: string, dirName: string, state: Record<string, unknown>): Promise<void> {
  const dir = join(root, dirName);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "state.json"), `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function baseState(taskId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    taskId,
    status: "created",
    currentNodeId: null,
    completedNodeIds: [],
    failedNodeIds: [],
    approvals: [],
    routeHistory: [],
    inFlight: null,
    warnings: [],
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

async function walkFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push(path);
    }
  }
  await walk(root);
  return files;
}

async function pollUntil(condition: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("pollUntil: timeout");
}

// ===========================================================================
// AC1 — Atomic writes
// ===========================================================================
describe("Phase 6 — AC1 atomic writes", () => {
  it("writeJsonAtomic leaves no temp file and persists valid JSON", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "state.json");
    await writeJsonAtomic(file, { a: 1, b: [true, "x"] });
    const parsed = JSON.parse(await readFile(file, "utf8"));
    assert.equal(parsed.a, 1);
    assert.deepEqual(parsed.b, [true, "x"]);
    const leftovers = (await readdir(root)).filter((name) => name.endsWith(".tmp"));
    assert.deepEqual(leftovers, []);
  });

  it("torn state.json is detected, never silently accepted", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new FileStateStore(root);
    await store.ensureTaskWorkspace("task_torn");
    await writeFile(join(root, "task_torn", "state.json"), '{"taskId": "task_torn", "status": "run', "utf8");
    const result = await readJsonStrict(join(root, "task_torn", "state.json"));
    assert.equal(result.ok, false);
    assert.equal(result.ok === false ? result.reason : "", "syntax");
    await assert.rejects(() => store.loadState("task_torn"), /corrupted_json_file:.*task_torn/u);
  });

  it("missing state reports missing_json_file with ENOENT", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new FileStateStore(root);
    const error = await store.loadState("task_missing").then(
      () => null,
      (e: Error & { code?: string }) => e
    );
    assert.ok(error, "expected loadState to reject");
    assert.equal((error as Error & { code?: string }).code, "ENOENT");
    assert.match((error as Error).message, /missing_json_file:.*task_missing/u);
  });

  it("repeated atomic overwrites keep the file valid (no torn intermediate)", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new FileStateStore(root);
    for (let index = 0; index < 25; index += 1) {
      await store.saveState({ taskId: "task_ow", status: `s${index}`, currentNodeId: null, completedNodeIds: [], failedNodeIds: [], approvals: [], routeHistory: [], inFlight: null, warnings: [], updatedAt: new Date().toISOString() });
    }
    const disk = JSON.parse(await readFile(join(root, "task_ow", "state.json"), "utf8"));
    assert.equal(disk.status, "s24");
    assert.equal((await readdir(join(root, "task_ow"))).filter((name) => name.endsWith(".tmp")).length, 0);
  });
});

// ===========================================================================
// AC2 — Audit integrity: crash tail vs. corruption
// ===========================================================================
describe("Phase 6 — AC2 audit integrity", () => {
  it("crash tail (partial final line) is salvaged; append continues", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const trail = new AuditTrail(root);
    for (let index = 0; index < 3; index += 1) {
      await trail.append({ level: "info", event: `e${index}`, taskId: "task_a", nodeId: null });
    }
    await appendFile(join(root, "task_a.audit.jsonl"), '{"seq":4,"partial"', "utf8");
    const raw = await trail.readRaw("task_a");
    assert.equal(raw.corrupted, false);
    assert.equal(raw.crashTailDropped, 1);
    assert.equal(raw.entries.length, 3);
    assert.equal(await trail.verify("task_a"), true);
    const fourth = await trail.append({ level: "info", event: "e4", taskId: "task_a", nodeId: null });
    assert.equal(fourth.seq, 4);
    assert.equal(await trail.verify("task_a"), true);
  });

  it("middle corruption flags the trail, empties read(), and append fails closed", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const trail = new AuditTrail(root);
    for (let index = 0; index < 3; index += 1) {
      await trail.append({ level: "info", event: `e${index}`, taskId: "task_c", nodeId: null });
    }
    const file = join(root, "task_c.audit.jsonl");
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    lines.splice(1, 0, "tampered-mid-line");
    await writeFile(file, `${lines.join("\n")}\n`, "utf8");
    const raw = await trail.readRaw("task_c");
    assert.equal(raw.corrupted, true);
    assert.deepEqual(await trail.read("task_c"), []);
    assert.equal(await trail.verify("task_c"), false);
    await assert.rejects(() => trail.append({ level: "info", event: "x", taskId: "task_c", nodeId: null }), /audit_trail_corrupted:task_c/u);
  });

  it("reordered sequence numbers are corruption, not a crash tail", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const trail = new AuditTrail(root);
    for (let index = 0; index < 2; index += 1) {
      await trail.append({ level: "info", event: `e${index}`, taskId: "task_r", nodeId: null });
    }
    const file = join(root, "task_r.audit.jsonl");
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    await writeFile(file, `${lines[1]}\n${lines[0]}\n`, "utf8");
    assert.equal(await trail.verify("task_r"), false);
    const raw = await trail.readRaw("task_r");
    assert.equal(raw.corrupted, true);
    assert.equal(raw.crashTailDropped, 0);
  });
});

// ===========================================================================
// AC3 — Write-ahead inFlight marker (executor)
// ===========================================================================
describe("Phase 6 — AC3 write-ahead inFlight marker", () => {
  function gatedSystem(root: string, behavior: "block" | "throw") {
    const system = createPhase1System(root);
    let releaseGate = (): void => {};
    let calls = 0;
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    for (const provider of system.providers) {
      const original = provider.execute.bind(provider);
      if (behavior === "block") {
        provider.execute = (request: CompletionRequest) => {
          calls += 1;
          return gate.then(() => original(request));
        };
      } else {
        provider.execute = async () => {
          calls += 1;
          throw new Error("provider exploded for phase 6 test");
        };
      }
    }
    return { system, releaseGate, getCalls: () => calls };
  }

  it("marker persisted BEFORE any provider call; cleared on completion", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const { system, releaseGate, getCalls } = gatedSystem(root, "block");
    const intake = system.intake.createMission({ objective: "Persist the in-flight marker prior to any provider call in phase 6" });
    const mission = intake.mission!;
    const plan = system.orchestrator.createPlan(mission, system.difficulty.assess(mission));
    const run = system.executor.execute(mission, plan);
    await pollUntil(async () => getCalls() > 0);

    const mid = JSON.parse(await readFile(join(root, mission.taskId, "state.json"), "utf8"));
    assert.equal(mid.status, "running");
    assert.ok(mid.inFlight && typeof mid.inFlight.nodeId === "string", "write-ahead marker must be on disk before the provider call");
    assert.ok(mid.inFlight.startedAt, "marker must carry a start timestamp");

    releaseGate();
    const result = await run;
    assert.equal(result.state.status, "completed");
    const after = JSON.parse(await readFile(join(root, mission.taskId, "state.json"), "utf8"));
    assert.equal(after.status, "completed");
    assert.equal(after.inFlight, null);
  });

  it("marker cleared on provider failure (terminal failure path)", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const { system } = gatedSystem(root, "throw");
    const intake = system.intake.createMission({ objective: "Trigger a provider failure to clear the in-flight marker" });
    const mission = intake.mission!;
    const plan = system.orchestrator.createPlan(mission, system.difficulty.assess(mission));
    const result = await system.executor.execute(mission, plan);
    assert.equal(result.state.status, "failed");
    assert.ok(result.state.failedNodeIds.length > 0);
    const after = JSON.parse(await readFile(join(root, mission.taskId, "state.json"), "utf8"));
    assert.equal(after.status, "failed");
    assert.equal(after.inFlight, null);
  });

  it("manual re-run resumes a crashed task and refreshes the marker (no silent auto-resume)", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    const intake = system.intake.createMission({ objective: "Resume a crashed task through an explicit manual re-run" });
    const mission = intake.mission!;
    const plan = system.orchestrator.createPlan(mission, system.difficulty.assess(mission));
    const first = plan.nodes[0];
    // Simulate a crash: state left running with a stale marker and one completed node.
    await writeState(root, mission.taskId, baseState(mission.taskId, {
      status: "running",
      currentNodeId: first.nodeId,
      completedNodeIds: [first.nodeId],
      inFlight: { nodeId: first.nodeId, startedAt: new Date(Date.now() - 3600_000).toISOString(), attempt: 0 },
    }));
    const scan = await interruptedTaskScan(root);
    assert.ok(scan.interrupted.some((info) => info.name === mission.taskId), "crashed task is identified as interrupted");
    assert.equal(scan.active.some((info) => info.name === mission.taskId), false);

    const result = await system.executor.execute(mission, plan);
    assert.equal(result.state.status, "completed");
    const after = JSON.parse(await readFile(join(root, mission.taskId, "state.json"), "utf8"));
    assert.equal(after.status, "completed");
    assert.equal(after.inFlight, null);
  });
});

// ===========================================================================
// AC4 — Interrupted task scan
// ===========================================================================
describe("Phase 6 — AC4 interrupted task scan", () => {
  it("separates crashed (stale/no marker) from actively-running tasks", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const now = Date.now();
    const stale = new Date(now - 60 * 60 * 1000).toISOString();
    const fresh = new Date(now - 1000).toISOString();
    await writeState(root, "task_stale", baseState("task_stale", { status: "running", currentNodeId: "n1", inFlight: { nodeId: "n1", startedAt: stale, attempt: 0 } }));
    await writeState(root, "task_fresh", baseState("task_fresh", { status: "running", currentNodeId: "n2", inFlight: { nodeId: "n2", startedAt: fresh, attempt: 0 } }));
    await writeState(root, "task_nomarker", baseState("task_nomarker", { status: "running", currentNodeId: "n3" }));
    await writeState(root, "task_done", baseState("task_done", { status: "completed", currentNodeId: null }));

    const scan = await interruptedTaskScan(root, now);
    assert.deepEqual(scan.interrupted.map((info) => info.name).sort(), ["task_nomarker", "task_stale"]);
    assert.deepEqual(scan.active.map((info) => info.name), ["task_fresh"]);
  });
});

// ===========================================================================
// AC5 — Clean safety guards
// ===========================================================================
describe("Phase 6 — AC5 clean safety guards", () => {
  it("active tasks are never removed (even --all); stale tmp files are cleaned", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const now = Date.now();
    await writeState(root, "task_active", baseState("task_active", { status: "running", currentNodeId: "n1", inFlight: { nodeId: "n1", startedAt: new Date(now - 1000).toISOString(), attempt: 0 } }));
    await writeState(root, "task_old", baseState("task_old", { status: "completed" }));
    const oldMtime = new Date(now - 48 * 60 * 60 * 1000);
    const oldDir = join(root, "task_old");
    await utimes(oldDir, oldMtime, oldMtime);
    await utimes(join(oldDir, "state.json"), oldMtime, oldMtime);
    const staleTmp = join(root, ".stale.tmp");
    await writeFile(staleTmp, "x");
    await utimes(staleTmp, new Date(now - ORPHAN_TMP_MAX_AGE_MS - 60_000), new Date(now - ORPHAN_TMP_MAX_AGE_MS - 60_000));
    const freshTmp = join(root, ".fresh.tmp");
    await writeFile(freshTmp, "x");

    const result = await cleanStaleTasks(root, { all: true });
    assert.deepEqual(result.removed, ["task_old"]);
    assert.deepEqual(result.activeRetained, ["task_active"]);
    assert.ok(result.removedStaleTmp.includes(".stale.tmp"));
    assert.ok(!result.removedStaleTmp.includes(".fresh.tmp"));
    assert.equal((await readdir(root)).includes("task_active"), true);
    assert.equal((await readdir(root)).includes("task_old"), false);
    assert.equal((await readdir(root)).includes(".stale.tmp"), false);
    assert.equal((await readdir(root)).includes(".fresh.tmp"), true);
  });

  it("dryRun lists removals without deleting anything", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeState(root, "task_old2", baseState("task_old2", { status: "completed" }));
    const oldMtime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    await utimes(join(root, "task_old2"), oldMtime, oldMtime);
    const dry = await cleanStaleTasks(root, { all: true, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.deepEqual(dry.removed, ["task_old2"]);
    assert.equal((await readdir(root)).includes("task_old2"), true);
  });
});

// ===========================================================================
// AC6 — Manifest migration
// ===========================================================================
describe("Phase 6 — AC6 manifest migration", () => {
  it("upgrade is atomic, idempotent, and counts tasks", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeState(root, "task_good", baseState("task_good", { status: "completed" }));
    const upgrade = await upgradeWorkspace(root);
    assert.equal(upgrade.upgraded, true);
    assert.equal(upgrade.verified, true);
    assert.equal(upgrade.taskCount, 1);
    assert.deepEqual(upgrade.errors, []);
    const manifest = await readManifest(root);
    assert.equal(manifest?.formatVersion, CURRENT_FORMAT_VERSION);
    assert.equal(manifest.taskCount, 1);

    const again = await upgradeWorkspace(root);
    assert.equal(again.upgraded, false);
    assert.equal(again.verified, true);
  });

  it("corrupt task state blocks the upgrade; nothing is committed", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeState(root, "task_bad", baseState("task_bad"));
    await writeFile(join(root, "task_bad", "state.json"), "{broken", "utf8");
    const result = await upgradeWorkspace(root);
    assert.equal(result.upgraded, false);
    assert.equal(result.verified, false);
    assert.ok(result.errors.some((error) => error.includes("task_bad")));
    assert.equal(await readManifest(root), null);
  });

  it("taskId/name mismatch blocks the upgrade", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeState(root, "task_mismatch", baseState("task_other", { status: "completed" }));
    const result = await upgradeWorkspace(root);
    assert.equal(result.upgraded, false);
    assert.ok(result.errors.some((error) => error.includes("task_mismatch")));
    assert.equal(await readManifest(root), null);
  });

  it("upgrade never rewrites or deletes source task state", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeState(root, "task_good", baseState("task_good", { status: "completed", currentNodeId: "n9" }));
    const before = await readFile(join(root, "task_good", "state.json"), "utf8");
    await upgradeWorkspace(root);
    const after = await readFile(join(root, "task_good", "state.json"), "utf8");
    assert.equal(after, before);
  });
});

// ===========================================================================
// AC7 — Restart reload
// ===========================================================================
describe("Phase 6 — AC7 restart reload", () => {
  it("state, audit and memory survive a full system recreation on the same root", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system1 = createPhase1System(root);
    const intake1 = system1.intake.createMission({ objective: "Run a durable end-to-end task for restart verification" });
    const mission1 = intake1.mission!;
    const plan1 = system1.orchestrator.createPlan(mission1, system1.difficulty.assess(mission1));
    const result1 = await system1.executor.execute(mission1, plan1);
    assert.equal(result1.state.status, "completed");

    const system2 = createPhase1System(root);
    const loaded = await system2.stateStore.loadState(mission1.taskId);
    assert.equal(loaded.status, "completed");
    assert.equal(loaded.warnings.length, 0);
    assert.equal(await system2.auditTrail.verify(mission1.taskId), true);
    const audit = await system2.auditTrail.read(mission1.taskId);
    assert.ok(audit.some((entry) => entry.event === "task_completed"), "completed event survives restart");
    const memory = await system2.sessionMemory.read(mission1.taskId);
    assert.ok(memory.length > 0, "session memory survives restart");
    assert.equal(await system2.sessionMemory.verify(mission1.taskId), true);

    const intake2 = system2.intake.createMission({ objective: "A second durable task after the restart" });
    const mission2 = intake2.mission!;
    const plan2 = system2.orchestrator.createPlan(mission2, system2.difficulty.assess(mission2));
    const result2 = await system2.executor.execute(mission2, plan2);
    assert.equal(result2.state.status, "completed");
    assert.equal(await system2.auditTrail.verify(mission2.taskId), true);
  });
});

// ===========================================================================
// AC8 — Parallel appends / records
// ===========================================================================
describe("Phase 6 — AC8 parallel appends and records", () => {
  it("20 concurrent audit appends serialize with unique sequence numbers", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const trail = new AuditTrail(root);
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) => trail.append({ level: "info", event: `p${index}`, taskId: "task_par", nodeId: null }))
    );
    const seqs = results.map((result) => result.seq).sort((a, b) => a - b);
    assert.deepEqual(seqs, Array.from({ length: 20 }, (_, index) => index + 1));
    assert.equal(await trail.verify("task_par"), true);
  });

  it("20 concurrent memory records stay complete and verifiable", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const memory = new SessionMemory(root);
    await Promise.all(Array.from({ length: 20 }, (_, index) => memory.record("task_mem", `n${index}`, `parallel entry ${index}`, { maxEntries: 100 })));
    const entries = await memory.read("task_mem");
    assert.equal(entries.length, 20);
    assert.equal(await memory.isCorrupt("task_mem"), false);
    assert.equal(await memory.verify("task_mem"), true);
  });

  it("20 concurrent failure records stay complete and valid", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const ledger = new FailureLedger(root);
    await Promise.all(
      Array.from({ length: 20 }, (_, index) => ledger.record({ taskId: "task_fail", nodeId: `n${index}`, phase: "execution", code: "execution_failed", message: `boom ${index}`, route: null, attempt: 0 }))
    );
    const records = await ledger.read("task_fail");
    assert.equal(records.length, 20);
    assert.equal(await ledger.isCorrupt("task_fail"), false);
  });

  it("fail-closed stores reject writes after corruption", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const memory = new SessionMemory(root);
    await memory.record("task_memc", "n0", "before corruption");
    await writeFile(join(root, "task_memc.memory.json"), "{torn", "utf8");
    await assert.rejects(() => memory.record("task_memc", "n1", "after corruption"), /session_memory_corrupted:task_memc/u);
    assert.equal(await memory.isCorrupt("task_memc"), true);

    const ledger = new FailureLedger(root);
    await ledger.record({ taskId: "task_failc", nodeId: "n0", phase: "execution", code: "execution_failed", message: "before", route: null, attempt: 0 });
    await writeFile(join(root, "task_failc.failures.json"), "{torn", "utf8");
    await assert.rejects(() => ledger.record({ taskId: "task_failc", nodeId: "n1", phase: "execution", code: "execution_failed", message: "after", route: null, attempt: 0 }), /failure_ledger_corrupted:task_failc/u);
  });
});

// ===========================================================================
// AC9 — Quota UNKNOWN preserved; no credentials persisted
// ===========================================================================
describe("Phase 6 — AC9 quota and credential safety", () => {
  it("UNKNOWN quota is never fabricated through the execution path", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase2System(root);
    const intake = system.intake.createMission({ objective: "Keep unknown quota unknown through a full execution" });
    const mission = intake.mission!;
    const plan = system.orchestrator.createPlan(mission, system.difficulty.assess(mission));
    const result = await system.executor.execute(mission, plan);
    assert.equal(result.state.status, "completed");
    const unknownAccount = system.accountRegistry.get("acct_anthropic");
    assert.ok(unknownAccount, "anthropic account present");
    assert.equal(unknownAccount.quota, null, "UNKNOWN quota stays UNKNOWN");
  });

  it("quota/account state is never persisted as files", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    const intake = system.intake.createMission({ objective: "Verify no quota or account ledger is ever written to disk" });
    const mission = intake.mission!;
    const plan = system.orchestrator.createPlan(mission, system.difficulty.assess(mission));
    await system.executor.execute(mission, plan);
    for (const file of await walkFiles(root)) {
      const content = await readFile(file, "utf8");
      assert.ok(!content.includes("tpmRemaining"), `quota state leaked into ${file}`);
      assert.ok(!content.includes("rpmRemaining"), `quota state leaked into ${file}`);
    }
  });

  it("credentials never persist into durable stores", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const fake = `sk-ant-phase6-secret-${RUN_SALT}`;
    const system = createPhase1System(root);
    const intake = system.intake.createMission({ objective: "Verify that no credential ever reaches the durable stores" });
    const mission = intake.mission!;
    const plan = system.orchestrator.createPlan(mission, system.difficulty.assess(mission));
    await system.executor.execute(mission, plan);
    await system.sessionMemory.record(mission.taskId, "n0", `connection string with ${fake} must be redacted`);
    await system.auditTrail.append({ level: "info", event: "cred_probe", taskId: mission.taskId, nodeId: null, data: { token: fake } });
    for (const file of await walkFiles(root)) {
      const content = await readFile(file, "utf8");
      assert.ok(!content.includes(fake), `credential leaked into ${file}`);
    }
  });

  it("consumeQuota refuses UNKNOWN accounts instead of fabricating numbers", () => {
    const account: AccountResource = {
      accountResourceId: "acct_unknown",
      providerId: "anthropic",
      accountIdentifier: "unknown",
      authenticationMethod: "api_key",
      policyStatus: "UNKNOWN",
      enabled: false,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    };
    assert.throws(() => consumeQuota(account, 100), /لا توجد quota/u);
  });
});

// ===========================================================================
// Storage-effect degradation — state is the commit point
// ===========================================================================
describe("Phase 6 — storage-effect degradation", () => {
  it("broken side store degrades to durable warnings; task still commits", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    const intake = system.intake.createMission({ objective: "Complete a task even though the audit side store is broken" });
    const mission = intake.mission!;
    await mkdir(join(root, `${mission.taskId}.audit.jsonl`), { recursive: true });
    const plan = system.orchestrator.createPlan(mission, system.difficulty.assess(mission));
    const result = await system.executor.execute(mission, plan);
    assert.equal(result.state.status, "completed");
    assert.ok(result.state.warnings.some((warning) => warning.startsWith("audit:")), "audit failure recorded as durable warning");
    const disk = JSON.parse(await readFile(join(root, mission.taskId, "state.json"), "utf8"));
    assert.equal(disk.status, "completed");
    assert.ok(disk.warnings.some((warning: string) => warning.startsWith("audit:")), "warning survives on disk");
  });
});
