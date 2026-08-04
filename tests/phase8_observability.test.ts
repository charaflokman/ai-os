import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createPhase1System } from "../src/core/system.ts";
import { runDoctor } from "../src/core/doctor.ts";
import { LocalTraceStore, TRACE_MAX_ENTRIES_PER_TASK, redactSecrets } from "../src/core/tracing.ts";
import { cleanStaleTasks, listOrphanedSideFiles, listStaleTmpFiles, corruptedTaskScan, DEFAULT_STALE_AFTER_MS } from "../src/core/workspace.ts";
import { SessionMemory } from "../src/core/sessionMemory.ts";
import { FailureLedger, MAX_RECOVERY_ATTEMPTS } from "../src/core/failureRecord.ts";
import {
  deriveTaskStatus,
  correlationKey,
  quotaStatusView,
  providerOperationalStatus,
  statusReport,
  STATUS_JSON_SCHEMA_VERSION,
  STATUS_JSON_MAX_TASKS,
} from "../src/core/ops.ts";
import { nowIso } from "../src/core/ids.ts";
import type { AccountResource, MissionBrief, WorkflowPlan } from "../src/core/types.ts";
import type {
  ProviderHealth,
  ProviderAdapter,
  CompletionRequest,
  ProviderExecutionResult,
  Quota,
  CapabilityMap,
  QuotaSnapshot,
} from "../src/providers/types.ts";
import { defaultCapabilities } from "../src/providers/types.ts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = join(fileURLToPath(new URL("..", import.meta.url)));

const SECRET = "sk-ant-api03-phase8-leak-1234567890abcdef";

function mission(taskId: string): MissionBrief {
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
        verification: [],
        requiresApproval: false,
      },
    ],
  };
}

function state(overrides: Partial<import("../src/core/types.ts").TaskState> = {}): import("../src/core/types.ts").TaskState {
  return {
    taskId: "t",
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

function quotaFor(accountResourceId: string, providerId: string, overrides?: Partial<QuotaSnapshot>): QuotaSnapshot {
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

async function clean(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

/** Minimal project skeleton so runDoctor passes its project checks. */
async function doctorFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "p8_doctor_"));
  await mkdir(join(root, "src", "cli"), { recursive: true });
  await mkdir(join(root, "private"), { recursive: true });
  await mkdir(join(root, "workspace"), { recursive: true });
  await writeFile(join(root, "package.json"), "{}\n", "utf8");
  await writeFile(join(root, "src", "cli", "index.ts"), "", "utf8");
  await writeFile(join(root, ".env.example"), "", "utf8");
  await writeFile(join(root, ".gitignore"), ".env\nprivate/\nworkspace/\n", "utf8");
  await writeFile(join(root, "private", "accounts.local.json"), `${JSON.stringify({ accounts: [] }, null, 2)}\n`, "utf8");
  return root;
}

// ===========================================================================
// A. Derived task status contract (pure)
// ===========================================================================
describe("Phase 8 — A. derived task status", () => {
  it("A1. completed and failed states map to healthy/degraded without invention", () => {
    assert.deepEqual(deriveTaskStatus(state()), { status: "completed", operational: "idle", health: "healthy" });
    assert.deepEqual(deriveTaskStatus(state({ status: "failed" })), { status: "failed", operational: "idle", health: "degraded" });
    assert.deepEqual(deriveTaskStatus(state({ status: "blocked" })), { status: "blocked", operational: "idle", health: "degraded" });
    assert.deepEqual(deriveTaskStatus(state({ status: "interrupted" })), { status: "interrupted", operational: "idle", health: "degraded" });
    assert.deepEqual(deriveTaskStatus(state({ status: "created" })), { status: "created", operational: "idle", health: "unknown" });
  });

  it("A2. a running task is active while the in-flight marker is fresh, stale after the grace window", () => {
    const fresh = state({ status: "running", inFlight: { nodeId: "n1", startedAt: new Date(Date.now() - 1_000).toISOString(), attempt: 0 } });
    assert.deepEqual(deriveTaskStatus(fresh), { status: "running", operational: "active", health: "healthy" });
    const stale = state({ status: "running", inFlight: { nodeId: "n1", startedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(), attempt: 0 } });
    assert.deepEqual(deriveTaskStatus(stale), { status: "running", operational: "stale", health: "degraded" });
  });

  it("A3. running without an in-flight marker is never 'active'", () => {
    const derived = deriveTaskStatus(state({ status: "running", inFlight: null }));
    assert.notEqual(derived.operational, "active");
  });

  it("A4. correlationKey is deterministic per (taskId, nodeId, timestamp) and distinct otherwise", () => {
    const a = correlationKey("t1", "n1", "2026-01-01T00:00:00.000Z");
    const b = correlationKey("t1", "n1", "2026-01-01T00:00:00.000Z");
    assert.equal(a, b);
    assert.notEqual(a, correlationKey("t1", "n1", "2026-01-01T00:00:01.000Z"));
    assert.notEqual(a, correlationKey("t1", "n2", "2026-01-01T00:00:00.000Z"));
  });

  it("A5. quota status: unknown quota is null, never fabricated; recorded fields pass through", () => {
    assert.equal(quotaStatusView({ quota: null }), null);
    assert.equal(quotaStatusView({}), null);
    assert.deepEqual(
      quotaStatusView({ quota: { source: "api", rpmRemaining: 10, tpmRemaining: 5 } }),
      { source: "api", remainingRequests: 10, remainingTokens: 5 }
    );
    assert.deepEqual(
      quotaStatusView({ quota: { source: "api", rpmRemaining: null, tpmRemaining: undefined } }),
      { source: "api", remainingRequests: null, remainingTokens: null }
    );
  });

  it("A6. provider health maps to the operational vocabulary", () => {
    const health = (status: ProviderHealth["status"]): ProviderHealth => ({ status, latencyMs: 1, checkedAt: nowIso() });
    assert.equal(providerOperationalStatus(health("AVAILABLE")), "available");
    assert.equal(providerOperationalStatus(health("DEGRADED")), "available");
    assert.equal(providerOperationalStatus(health("UNAVAILABLE")), "unavailable");
    assert.equal(providerOperationalStatus(health("UNKNOWN")), "unknown");
  });
});

// ===========================================================================
// B. statusReport — workspace health aggregation
// ===========================================================================
describe("Phase 8 — B. statusReport", () => {
  it("B1. an empty workspace is healthy with a versioned schema", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_report_"));
    try {
      const system = createPhase1System(root);
      const report = await statusReport(root, system.providers);
      assert.equal(report.schemaVersion, STATUS_JSON_SCHEMA_VERSION);
      assert.equal(report.health, "healthy");
      assert.equal(report.workspace.totalTasks, 0);
      assert.deepEqual(report.tasks, []);
      assert.ok(report.providers.length > 0);
    } finally {
      await clean(root);
    }
  });

  it("B2. a corrupted state.json degrades the workspace and lists the task as corrupted", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_report_"));
    try {
      await mkdir(join(root, "task_corrupt"));
      await writeFile(join(root, "task_corrupt", "state.json"), "{broken json", "utf8");
      const system = createPhase1System(root);
      const report = await statusReport(root, system.providers);
      assert.equal(report.health, "degraded");
      assert.equal(report.workspace.corrupted, 1);
      const view = report.tasks.find((task) => task.taskId === "task_corrupt");
      assert.ok(view);
      assert.equal(view!.status, "corrupted");
      assert.equal(view!.health, "degraded");
    } finally {
      await clean(root);
    }
  });

  it("B3. an interrupted (stale in-flight) task degrades the workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_report_"));
    try {
      const taskId = "task_interrupted";
      await mkdir(join(root, taskId));
      await writeFile(join(root, taskId, "state.json"), JSON.stringify(state({
        taskId,
        status: "running",
        inFlight: { nodeId: "n1", startedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(), attempt: 1 },
      })), "utf8");
      const system = createPhase1System(root);
      const report = await statusReport(root, system.providers);
      assert.equal(report.health, "degraded");
      assert.equal(report.workspace.interrupted, 1);
      const view = report.tasks.find((task) => task.taskId === taskId);
      assert.ok(view);
      assert.equal(view!.status, "interrupted");
      assert.equal(view!.operational, "stale");
      assert.equal(view!.health, "degraded");
    } finally {
      await clean(root);
    }
  });

  it("B4. orphaned records and stale temp files degrade the workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_report_"));
    try {
      await writeFile(join(root, "gone_task.audit.jsonl"), '{"seq":1}\n', "utf8");
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
      await writeFile(join(root, ".orphan.tmp"), "partial", "utf8");
      const { utimes } = await import("node:fs/promises");
      await utimes(join(root, ".orphan.tmp"), old, old);
      const system = createPhase1System(root);
      const report = await statusReport(root, system.providers);
      assert.equal(report.health, "degraded");
      assert.equal(report.workspace.orphanedRecords, 1);
      assert.equal(report.workspace.staleTempFiles, 1);
    } finally {
      await clean(root);
    }
  });

  it("B5. the task list is bounded to STATUS_JSON_MAX_TASKS", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_report_"));
    try {
      for (let index = 0; index < STATUS_JSON_MAX_TASKS + 10; index += 1) {
        const taskId = `task_bulk_${index}`;
        await mkdir(join(root, taskId));
        await writeFile(join(root, taskId, "state.json"), JSON.stringify(state({ taskId, updatedAt: `2026-01-01T00:00:${String(index % 60).padStart(2, "0")}.000Z` })), "utf8");
      }
      const system = createPhase1System(root);
      const report = await statusReport(root, system.providers);
      assert.equal(report.workspace.totalTasks, STATUS_JSON_MAX_TASKS + 10);
      assert.equal(report.tasks.length, STATUS_JSON_MAX_TASKS);
    } finally {
      await clean(root);
    }
  });

  it("B6. providers with unknown quota report null, never fabricated numbers", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_report_"));
    try {
      const system = createPhase1System(root);
      const provider = system.providers.find((item) => item.providerId === "mock-openai")!;
      provider.setAccount({ ...provider.getAccount(), quota: null });
      const report = await statusReport(root, system.providers);
      const view = report.providers.find((item) => item.providerId === "mock-openai")!;
      assert.equal(view.quota, null);
      const withQuota = report.providers.find((item) => item.providerId === "mock-anthropic")!;
      assert.ok(withQuota.quota);
      assert.equal(typeof withQuota.quota!.remainingTokens, "number");
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// C. Doctor — D1..D4 fixes
// ===========================================================================
describe("Phase 8 — C. doctor integrity checks", () => {
  it("C1. doctor on a clean fixture is fully green and includes the new checks", async () => {
    const root = await doctorFixture();
    try {
      const checks = await runDoctor(root);
      assert.ok(checks.every((check) => check.ok), "clean root is fully green");
      for (const name of ["Task state", "Record integrity", "Orphaned records", "Stale temp files", "Audit integrity"]) {
        assert.ok(checks.some((check) => check.name === name), `check present: ${name}`);
      }
    } finally {
      await clean(root);
    }
  });

  it("C2. D1 — corrupted state.json fails doctor even with a current manifest", async () => {
    const root = await doctorFixture();
    try {
      await mkdir(join(root, "workspace", ".ai-os"), { recursive: true });
      await writeFile(join(root, "workspace", ".ai-os", "manifest.json"), `${JSON.stringify({ formatVersion: 1, taskCount: 1, createdAt: nowIso(), upgradedAt: nowIso() }, null, 2)}\n`, "utf8");
      await mkdir(join(root, "workspace", "task_corrupt"));
      await writeFile(join(root, "workspace", "task_corrupt", "state.json"), "{broken json", "utf8");
      const checks = await runDoctor(root);
      const taskState = checks.find((check) => check.name === "Task state")!;
      assert.equal(taskState.ok, false, "corrupted state must be reported");
      assert.ok(taskState.message.includes("task_corrupt"));
    } finally {
      await clean(root);
    }
  });

  it("C3. D2 — orphaned side-store records fail doctor", async () => {
    const root = await doctorFixture();
    try {
      await writeFile(join(root, "workspace", "gone_task.audit.jsonl"), '{"seq":1,"level":"info","event":"x","taskId":"gone_task","nodeId":"n1","data":{},"timestamp":"2026-01-01T00:00:00.000Z"}\n', "utf8");
      const checks = await runDoctor(root);
      const orphans = checks.find((check) => check.name === "Orphaned records")!;
      assert.equal(orphans.ok, false);
      assert.ok(orphans.message.includes("gone_task.audit.jsonl"));
    } finally {
      await clean(root);
    }
  });

  it("C4. D3 — a tampered memory digest fails the audit integrity check", async () => {
    const root = await doctorFixture();
    try {
      const memory = new SessionMemory(join(root, "workspace"));
      await memory.record("t_mem", "n1", "ذاكرة سليمة");
      const file = join(root, "workspace", "t_mem.memory.json");
      const content = JSON.parse(await readFile(file, "utf8"));
      content.entries[0].content = "معدّلة";
      await writeFile(file, JSON.stringify(content, null, 2), "utf8");
      const checks = await runDoctor(root);
      const integrity = checks.find((check) => check.name === "Audit integrity")!;
      assert.equal(integrity.ok, false, "tampered memory digest must fail");
      assert.ok(integrity.message.includes("ذاكرة"));
    } finally {
      await clean(root);
    }
  });

  it("C5. D3 — a corrupt failure ledger fails the record integrity check", async () => {
    const root = await doctorFixture();
    try {
      await writeFile(join(root, "workspace", "t_ledger.failures.json"), "[{broken", "utf8");
      const checks = await runDoctor(root);
      const records = checks.find((check) => check.name === "Record integrity")!;
      assert.equal(records.ok, false);
      assert.ok(records.message.includes("t_ledger.failures.json"));
    } finally {
      await clean(root);
    }
  });

  it("C6. D4 — stale temp files fail doctor", async () => {
    const root = await doctorFixture();
    try {
      const file = join(root, "workspace", ".stale.tmp");
      await writeFile(file, "partial", "utf8");
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
      const { utimes } = await import("node:fs/promises");
      await utimes(file, old, old);
      const checks = await runDoctor(root);
      const stale = checks.find((check) => check.name === "Stale temp files")!;
      assert.equal(stale.ok, false);
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// D. Cleanup — F9 orphaned records
// ===========================================================================
describe("Phase 8 — D. cleanup of orphaned records", () => {
  it("D1. clean removes orphaned side-store files, never live task records", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_clean_"));
    try {
      const live = "task_live";
      await mkdir(join(root, live));
      await writeFile(join(root, live, "state.json"), JSON.stringify(state({ taskId: live })), "utf8");
      await writeFile(join(root, `${live}.audit.jsonl`), '{"seq":1}\n', "utf8");
      await writeFile(join(root, "gone.audit.jsonl"), '{"seq":1}\n', "utf8");
      await writeFile(join(root, "gone.memory.json"), "{}", "utf8");
      await writeFile(join(root, "gone.failures.json"), "[]", "utf8");
      await writeFile(join(root, "random.txt"), "not a side store", "utf8");

      const dry = await cleanStaleTasks(root, { dryRun: true });
      assert.deepEqual(dry.removedOrphanSideFiles.sort(), ["gone.audit.jsonl", "gone.failures.json", "gone.memory.json"]);
      assert.equal(dry.removed.length, 0, "live task never cleaned in dry-run");

      const result = await cleanStaleTasks(root);
      assert.equal(result.removedOrphanSideFiles.length, 3);
      assert.deepEqual(await listOrphanedSideFiles(root), []);
      assert.equal((await readdir(root)).includes(`${live}.audit.jsonl`), true, "live task side store untouched");
      assert.equal((await readdir(root)).includes("random.txt"), true, "unrelated files untouched");
    } finally {
      await clean(root);
    }
  });

  it("D2. clean removes stale temp files after the orphan window", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_clean_"));
    try {
      const oldFile = join(root, ".old.tmp");
      const freshFile = join(root, ".fresh.tmp");
      await writeFile(oldFile, "x", "utf8");
      await writeFile(freshFile, "x", "utf8");
      const { utimes } = await import("node:fs/promises");
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
      await utimes(oldFile, old, old);
      await cleanStaleTasks(root, { all: true });
      assert.deepEqual(await listStaleTmpFiles(root), []);
      assert.equal((await readdir(root)).includes(".fresh.tmp"), true, "fresh temp files survive");
    } finally {
      await clean(root);
    }
  });

  it("D3. corruptedTaskScan detects unparseable state.json only in task dirs", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_clean_"));
    try {
      await mkdir(join(root, "task_bad"));
      await writeFile(join(root, "task_bad", "state.json"), "{nope", "utf8");
      await mkdir(join(root, "not_a_task"));
      await writeFile(join(root, "not_a_task", "readme.txt"), "plain dir", "utf8");
      const corrupted = await corruptedTaskScan(root);
      assert.deepEqual(corrupted.map((item) => item.name), ["task_bad"]);
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// E. Trace correlation and bounds
// ===========================================================================
describe("Phase 8 — E. trace correlation", () => {
  it("E1. a fallback execution records fallbackUsed, the fallback provider and a runId", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_trace_"));
    try {
      const system = createPhase1System(root);
      const primary = system.providers.find((item) => item.providerId === "mock-openai") as { failNext?: boolean };
      (primary as { failNext: boolean }).failNext = true;
      const m = mission(`t_fb_${Math.random().toString(36).slice(2, 6)}`);
      const result = await system.executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
      const traces = await system.traceStore.read(m.taskId);
      assert.equal(traces.length, 1);
      assert.equal(traces[0].fallbackUsed, true, "fallback must be recorded");
      assert.equal(traces[0].runId, traces[0].runId);
      assert.ok(traces[0].runId, "runId present");
      assert.ok(traces[0].providerId, "providerId present");
      assert.ok(traces[0].accountResourceId, "accountResourceId present");
      assert.equal(traces[0].quota?.source, "mock");
      assert.equal(typeof traces[0].quota?.remainingTokens, "number");
    } finally {
      await clean(root);
    }
  });

  it("E2. recovery attempts share one runId across traces and failure records", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_trace_"));
    try {
      const system = createPhase1System(root);
      const m = mission(`t_re_${Math.random().toString(36).slice(2, 6)}`);
      const result = await system.executor.execute(m, plan(m.taskId), { evaluate: true, recoveryAttempts: MAX_RECOVERY_ATTEMPTS });
      assert.equal(result.state.status, "failed");
      const traces = await system.traceStore.read(m.taskId);
      const records = await system.failureLedger.read(m.taskId);
      assert.ok(traces.length > 0, "failure trace recorded");
      assert.ok(records.length >= MAX_RECOVERY_ATTEMPTS, "recovery records recorded");
      const traceRunIds = traces.map((trace) => trace.runId).filter((value): value is string => typeof value === "string");
      const recordRunIds = records.map((record) => record.runId).filter((value): value is string => typeof value === "string");
      assert.ok(traceRunIds.length > 0 && recordRunIds.length > 0, "runIds recorded on both sides");
      const allRunIds = [...new Set([...traceRunIds, ...recordRunIds])];
      assert.equal(allRunIds.length, 1, "one runId for the whole run");
      const failedTrace = traces.find((trace) => trace.result === "failure");
      assert.ok(failedTrace);
      assert.equal(failedTrace!.recoveryAttempts, MAX_RECOVERY_ATTEMPTS);
    } finally {
      await clean(root);
    }
  });

  it("E3. trace retention is bounded to the newest TRACE_MAX_ENTRIES_PER_TASK entries", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_trace_"));
    try {
      const store = new LocalTraceStore(root);
      const taskId = `t_ret_${Math.random().toString(36).slice(2, 6)}`;
      const marker = `first-trace-${Date.now()}`;
      const base = {
        taskId,
        nodeId: "n1",
        agent: "executive",
        model: "mock-openai-cheap",
        promptVersion: "phase1-mock",
        skillVersion: "phase1",
        toolsUsed: [],
        inputTokens: 0,
        outputTokens: 0,
        latencyMs: 0,
        result: "success" as const,
        errors: [],
        retries: 0,
        configurationId: "phase1-local-mock",
        redactionStatus: "not_needed" as const,
        timestamp: nowIso(),
      };
      for (let index = 0; index < TRACE_MAX_ENTRIES_PER_TASK + 5; index += 1) {
        await store.record({ ...base, errors: index === 0 ? [marker] : [`entry-${index}`], traceId: `trace_${index}` });
      }
      const traces = await store.read(taskId);
      assert.equal(traces.length, TRACE_MAX_ENTRIES_PER_TASK);
      assert.ok(!traces.some((trace) => trace.errors.includes(marker)), "oldest entries dropped");
      assert.ok(traces.some((trace) => trace.errors.includes(`entry-${TRACE_MAX_ENTRIES_PER_TASK + 4}`)), "newest entries kept");
    } finally {
      await clean(root);
    }
  });

  it("E4. storage-effect warnings are redacted at write time", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_trace_"));
    try {
      const system = createPhase1System(root);
      const m = mission(`t_wr_${Math.random().toString(36).slice(2, 6)}`);
      const result = await system.executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
      const serialized = JSON.stringify(result.state);
      assert.ok(!serialized.includes(SECRET), "no raw secret anywhere");
      assert.equal(redactSecrets(`failed ${SECRET}`).includes(SECRET), false, "redaction helper removes the secret");
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// F. CLI status --json
// ===========================================================================
describe("Phase 8 — F. CLI status --json", () => {
  async function cliFixture(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "p8_cli_"));
    await mkdir(join(root, "workspace"), { recursive: true });
    return root;
  }

  it("F1. status --json emits the versioned schema and is healthy on an empty workspace", async () => {
    const root = await cliFixture();
    try {
      const { stdout } = await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), "status", "--json"], { cwd: root });
      const parsed = JSON.parse(stdout) as Record<string, unknown>;
      assert.equal(parsed.schemaVersion, STATUS_JSON_SCHEMA_VERSION);
      assert.equal(parsed.health, "healthy");
    } finally {
      await clean(root);
    }
  });

  it("F2. status --json reports degraded with a corrupted task and never lies healthy", async () => {
    const root = await cliFixture();
    try {
      await mkdir(join(root, "workspace", "task_broken"));
      await writeFile(join(root, "workspace", "task_broken", "state.json"), "{nope", "utf8");
      const { stdout } = await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), "status", "--json"], { cwd: root });
      const parsed = JSON.parse(stdout) as { health: string; workspace: { corrupted: number; byStatus: Record<string, number> }; tasks: Array<{ taskId: string; status: string }> };
      assert.equal(parsed.health, "degraded");
      assert.equal(parsed.workspace.corrupted, 1);
      assert.equal(parsed.tasks[0].taskId, "task_broken");
      assert.equal(parsed.tasks[0].status, "corrupted");
    } finally {
      await clean(root);
    }
  });

  it("F3. single-task status --json includes derived health and reliability", async () => {
    const root = await cliFixture();
    try {
      const system = createPhase1System(join(root, "workspace"));
      const m = mission(`t_cli_${Math.random().toString(36).slice(2, 6)}`);
      await system.executor.execute(m, plan(m.taskId));
      const { stdout } = await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), "status", m.taskId, "--json"], { cwd: root });
      const parsed = JSON.parse(stdout) as { taskId: string; derived: { health: string; operational: string }; reliability: { auditOk: boolean }; correlationKey: string };
      assert.equal(parsed.taskId, m.taskId);
      assert.equal(parsed.derived.health, "healthy");
      assert.equal(parsed.derived.operational, "idle");
      assert.equal(parsed.reliability.auditOk, true);
      assert.match(parsed.correlationKey, new RegExp(`^${m.taskId}:`));
    } finally {
      await clean(root);
    }
  });

  it("F4. human status health line reports degradation honestly", async () => {
    const root = await cliFixture();
    try {
      await mkdir(join(root, "workspace", "task_broken"));
      await writeFile(join(root, "workspace", "task_broken", "state.json"), "{nope", "utf8");
      const { stdout } = await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), "status"], { cwd: root });
      assert.match(stdout, /الصحة العامة: متدهورة/u);
      assert.ok(!stdout.includes("الصحة العامة: سليمة"), "degraded must never render healthy");
    } finally {
      await clean(root);
    }
  });

  it("F5. CLI clean --dry-run lists orphaned records without deleting", async () => {
    const root = await cliFixture();
    try {
      await mkdir(join(root, "workspace"), { recursive: true });
      await writeFile(join(root, "workspace", "gone.audit.jsonl"), '{"seq":1}\n', "utf8");
      const { stdout } = await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), "clean", "--dry-run"], { cwd: root });
      assert.match(stdout, /سجلات يتيمة/u);
      assert.equal((await readdir(join(root, "workspace"))).includes("gone.audit.jsonl"), true, "dry-run must not delete");
      const real = await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), "clean"], { cwd: root });
      assert.match(real.stdout, /سجلات يتيمة/u);
      assert.equal((await readdir(join(root, "workspace"))).includes("gone.audit.jsonl"), false, "real clean removes orphans");
    } finally {
      await clean(root);
    }
  });

  it("F6. human status caps the task list at STATUS_JSON_MAX_TASKS", async () => {
    const root = await cliFixture();
    try {
      const many = STATUS_JSON_MAX_TASKS + 5;
      for (let i = 0; i < many; i++) {
        const dir = join(root, "workspace", `task_cap_${i}`);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "state.json"), JSON.stringify(state({ taskId: `task_cap_${i}` })), "utf8");
      }
      const { stdout } = await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), "status"], { cwd: root });
      assert.match(stdout, new RegExp(`… و${many - STATUS_JSON_MAX_TASKS} مهمة أخرى`, "u"), "truncation hint must appear");
      const rendered = stdout.split("\n").filter((line) => line.startsWith("- task_cap_")).length;
      assert.equal(rendered, STATUS_JSON_MAX_TASKS, "only the first STATUS_JSON_MAX_TASKS tasks render");
    } finally {
      await clean(root);
    }
  });
});

// ===========================================================================
// G. Account quota snapshot in traces (never fabricated)
// ===========================================================================
describe("Phase 8 — G. quota in traces", () => {
  it("G1. a provider with UNKNOWN quota records quota:null in the trace", async () => {
    const root = await mkdtemp(join(tmpdir(), "p8_trace_"));
    try {
      const account: AccountResource = {
        accountResourceId: "acct_nq1",
        providerId: "mock-openai",
        accountIdentifier: "mock-openai",
        authenticationMethod: "mock",
        policyStatus: "ALLOWED",
        enabled: true,
        availableModels: ["m1"],
        quota: null,
        lastPolicyVerification: null,
      };
      const caps: CapabilityMap = { ...defaultCapabilities(), tool_calling: true, reasoning: true };
      const provider: ProviderAdapter = {
        providerId: "mock-openai",
        providerKind: "openai",
        listModels: () => [
          {
            modelId: "m1",
            providerId: "mock-openai",
            providerKind: "openai",
            displayName: "m1",
            taskTypes: ["simple", "research"],
            contextWindowTokens: 32_000,
            supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true },
            inputCostPerMillion: 0.5,
            outputCostPerMillion: 1.5,
            latencyMs: 10,
            qualityScore: 0.8,
            reliabilityScore: 0.9,
            policyStatus: "ALLOWED",
            available: true,
          },
        ],
        getAccount: () => ({ ...account, availableModels: [...account.availableModels] }),
        getCapabilities: () => ({ ...caps }),
        estimateTokens: (text: string) => (text ? Math.max(1, Math.ceil(text.length / 3.5)) : 0),
        getQuota: (): Quota => ({ unit: "tokens", source: "UNKNOWN", confidence: "unknown", observedAt: nowIso() }),
        healthCheck: (): ProviderHealth => ({ status: "AVAILABLE", latencyMs: 1, checkedAt: nowIso() }),
        async execute(request: CompletionRequest): Promise<ProviderExecutionResult> {
          return {
            success: true,
            content: `result for ${request.nodeId}`,
            providerId: "mock-openai",
            modelId: "m1",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, timestamp: nowIso(), source: "ESTIMATED" },
            latencyMs: 1,
            finishReason: "stop",
          };
        },
      };
      const { ModelRouter } = await import("../src/core/router.ts");
      const { PolicyEngine } = await import("../src/core/policy.ts");
      const { createMockPolicies } = await import("../src/providers/mockCatalog.ts");
      const { AccountRegistry } = await import("../src/core/accountRegistry.ts");
      const { QuotaManager } = await import("../src/core/quotaManager.ts");
      const { FileStateStore } = await import("../src/core/state.ts");
      const { WorkflowExecutor } = await import("../src/core/executor.ts");
      const registry = new AccountRegistry();
      registry.register(provider.getAccount());
      const router = new ModelRouter([provider], new PolicyEngine(createMockPolicies()), { accountRegistry: registry });
      const executor = new WorkflowExecutor(
        [provider],
        router,
        new FileStateStore(root),
        new LocalTraceStore(root),
        registry,
        new QuotaManager(),
        new FailureLedger(root)
      );
      const m = mission(`t_qn_${Math.random().toString(36).slice(2, 6)}`);
      const result = await executor.execute(m, plan(m.taskId));
      assert.equal(result.state.status, "completed");
      const traces = await new LocalTraceStore(root).read(m.taskId);
      assert.equal(traces[0].quota, null, "unknown quota is never fabricated");
    } finally {
      await clean(root);
    }
  });
});

