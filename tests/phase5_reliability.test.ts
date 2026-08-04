/**
 * Phase 5 — Production Reliability Composition.
 *
 * Proves that the reliability layer (tamper-evident audit, bounded verifiable
 * session memory, classified failure ledger) is wired into the PRODUCTION
 * composition (createPhase1System / createPhase2System / CLI) and that every
 * production artifact is redacted, verifiable and owned by the workspace model
 * — while the executor's component-optional unit contract and all execution
 * semantics (no default evaluation/recovery) remain unchanged.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { createPhase1System, createPhase2System } from "../src/core/system.ts";
import { WorkflowExecutor } from "../src/core/executor.ts";
import { FileStateStore } from "../src/core/state.ts";
import { LocalTraceStore } from "../src/core/tracing.ts";
import { ModelRouter } from "../src/core/router.ts";
import { PolicyEngine } from "../src/core/policy.ts";
import { AuditTrail } from "../src/core/audit.ts";
import { SessionMemory } from "../src/core/sessionMemory.ts";
import { FailureLedger } from "../src/core/failureRecord.ts";
import { createMockProviders, createMockPolicies } from "../src/providers/mockCatalog.ts";
import { createOpenAIPolicy } from "../src/providers/openai/openaiFactory.ts";
import { nowIso } from "../src/core/ids.ts";
import { runDoctor } from "../src/core/doctor.ts";
import type { AccountResource, DifficultyProfile, MissionBrief, ProviderPolicy, QuotaSnapshot, WorkflowPlan } from "../src/core/types.ts";
import type { ProviderAdapter, ModelCatalogEntry, CapabilityMap, ProviderHealth, Quota } from "../src/providers/types.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO_ROOT, "src", "cli", "index.ts");
const FAKE_KEY = "sk-phase5-reliability-fake-secret-1234567890123456789";
const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function freshRoot(): Promise<string> {
  const root = join(tmpdir(), `phase5_${Math.random().toString(36).slice(2)}`);
  await mkdir(root, { recursive: true });
  return root;
}

async function listFilesUnder(root: string): Promise<string[]> {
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

function mission(taskId: string): MissionBrief {
  return {
    taskId,
    objective: "Phase 5 reliability",
    successCriteria: ["ok"],
    context: "",
    requiredOutput: "text",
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

function quotaFor(providerId: string, accountResourceId: string): QuotaSnapshot {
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
  };
}

function makeAccount(providerId: string, accountResourceId: string): AccountResource {
  return {
    accountResourceId,
    providerId,
    accountIdentifier: `${providerId}-live`,
    authenticationMethod: "api_key",
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: ["secret-probe-model"],
    quota: quotaFor(providerId, accountResourceId),
    lastPolicyVerification: null,
  };
}

/** Provider whose execute() throws an error containing a fake API key. */
function makeSecretThrowingProvider(): ProviderAdapter {
  const account = makeAccount("secret-probe", "acct_secret_probe");
  const model: ModelCatalogEntry = {
    modelId: "secret-probe-model",
    providerId: "secret-probe",
    providerKind: "openai",
    displayName: "Secret probe",
    taskTypes: ["simple"],
    contextWindowTokens: 128_000,
    supports: { tools: true, structuredOutput: true, vision: true, citations: true, code: true },
    inputCostPerMillion: 0.15,
    outputCostPerMillion: 0.6,
    latencyMs: 100,
    qualityScore: 0.8,
    reliabilityScore: 0.9,
    policyStatus: "ALLOWED",
    available: true,
  };
  const capabilities: CapabilityMap = { tool_calling: true, coding: true, vision: false, structured_output: true, citations: false };
  const health: ProviderHealth = { status: "AVAILABLE", latencyMs: 1, checkedAt: nowIso() };
  const quota: Quota = { source: "MANUAL", remaining: 1000, limit: 2000, unit: "tokens", resetAt: null };
  return {
    providerId: "secret-probe",
    providerKind: "openai",
    listModels: () => [model],
    getAccount: () => account,
    getCapabilities: () => capabilities,
    estimateTokens: (text: string) => Math.max(1, Math.ceil(text.length / 4)),
    getQuota: () => quota,
    healthCheck: () => health,
    execute: () => {
      throw new Error(`boom ${FAKE_KEY}`);
    },
    classifyError: () => "UNKNOWN_ERROR",
    complete: () => ({ providerId: "secret-probe", modelId: "secret-probe-model", text: "x", inputTokens: 1, outputTokens: 1, latencyMs: 1 }),
  } as unknown as ProviderAdapter;
}

async function cliRun(cwd: string, args: string[]): Promise<{ stdout: string; code: number }> {
  try {
    const { stdout } = await execFileAsync(process.execPath, [CLI, ...args], { cwd, timeout: 120_000 });
    return { stdout, code: 0 };
  } catch (error) {
    const e = error as { code?: number; stdout?: string };
    return { stdout: e.stdout ?? "", code: e.code ?? 1 };
  }
}

/** Full repo skeleton so every doctor file/env check passes (mirrors phase3.0 N1). */
async function doctorFixture(): Promise<string> {
  const root = join(tmpdir(), `phase5_doctor_${Math.random().toString(36).slice(2)}`);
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
// A. Production composition wiring
// ===========================================================================
describe("Phase 5 — A. production reliability wiring", () => {
  it("A1. createPhase1System wires audit, session memory and failure ledger into the executor", () => {
    const system = createPhase1System();
    const summary = system.executor.reliabilitySummary;
    assert.deepEqual(summary, { audit: true, sessionMemory: true, failureLedger: true });
    assert.equal(typeof system.auditTrail.append, "function");
    assert.equal(typeof system.sessionMemory.record, "function");
    assert.equal(typeof system.failureLedger.record, "function");
  });

  it("A2. createPhase2System wires the same reliability layer", () => {
    const system = createPhase2System();
    assert.deepEqual(system.executor.reliabilitySummary, { audit: true, sessionMemory: true, failureLedger: true });
  });

  it("A3. executor built without components keeps the optional unit contract (no records, no files)", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const [provider] = createMockProviders();
    const router = new ModelRouter([provider], new PolicyEngine(createMockPolicies()));
    const executor = new WorkflowExecutor([provider], router, new FileStateStore(root), new LocalTraceStore(root));
    assert.deepEqual(executor.reliabilitySummary, { audit: false, sessionMemory: false, failureLedger: false });

    const m = mission(`t5_a3_${Math.random().toString(36).slice(2, 6)}`);
    const result = await executor.execute(m, plan(m.taskId));
    assert.equal(result.state.status, "completed");
    const files = await listFilesUnder(root);
    assert.ok(!files.some((f) => f.endsWith(".audit.jsonl")), "no audit files");
    assert.ok(!files.some((f) => f.endsWith(".memory.json")), "no memory files");
    assert.ok(!files.some((f) => f.endsWith(".failures.json")), "no failure files");
  });
});

// ===========================================================================
// B. Production artifacts
// ===========================================================================
describe("Phase 5 — B. production reliability artifacts", () => {
  it("B1. a production mission writes a verifiable hash-chained audit trail", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    const m = mission(`t5_b1_${Math.random().toString(36).slice(2, 6)}`);
    const result = await system.executor.execute(m, plan(m.taskId));
    assert.equal(result.state.status, "completed");

    const trail = new AuditTrail(root);
    assert.equal(await trail.verify(m.taskId), true, "hash chain must verify");
    const entries = await trail.read(m.taskId);
    assert.equal(entries[0].event, "mission_started");
    const events = entries.map((entry) => entry.event);
    assert.ok(events.includes("node_started"));
    assert.ok(events.includes("node_completed"));
    assert.ok(events.includes("task_completed"));
    assert.ok(entries.every((entry) => entry.level === "info"));
  });

  it("B2. a production mission persists verifiable session memory", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    const m = mission(`t5_b2_${Math.random().toString(36).slice(2, 6)}`);
    const result = await system.executor.execute(m, plan(m.taskId));
    assert.equal(result.state.status, "completed");

    const memory = new SessionMemory(root);
    assert.equal(await memory.verify(m.taskId), true, "memory digest must verify");
    const entries = await memory.read(m.taskId);
    assert.ok(entries.some((entry) => entry.nodeId === "n1" && entry.content.includes("اكتملت")), "completion remembered");
  });

  it("B3. a dispatch failure persists a classified failure record and audit entry", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    for (const account of system.accountRegistry.list()) {
      system.accountRegistry.disable(account.accountResourceId);
    }
    const m = mission(`t5_b3_${Math.random().toString(36).slice(2, 6)}`);
    const result = await system.executor.execute(m, plan(m.taskId));
    assert.equal(result.state.status, "failed");
    assert.ok(result.state.failedNodeIds.includes("n1"));

    const ledger = new FailureLedger(root);
    const records = await ledger.read(m.taskId);
    assert.equal(records.length, 1);
    assert.equal(records[0].phase, "dispatch");
    assert.equal(records[0].code, "no_route");

    const trail = new AuditTrail(root);
    const events = (await trail.read(m.taskId)).map((entry) => entry.event);
    assert.ok(events.includes("dispatch_failed"));
    assert.ok(events.includes("task_finished"));
    assert.equal(await trail.verify(m.taskId), true);
  });

  it("B4. an execution failure with a secret in the error redacts every persisted artifact", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const provider = makeSecretThrowingProvider();
    const policy: ProviderPolicy = { ...createOpenAIPolicy("secret-probe"), policyStatus: "ALLOWED", reviewRequiredBeforeUse: false };
    const router = new ModelRouter([provider], new PolicyEngine([policy]));
    const ledger = new FailureLedger(root);
    const audit = new AuditTrail(root);
    const memory = new SessionMemory(root);
    const executor = new WorkflowExecutor([provider], router, new FileStateStore(root), new LocalTraceStore(root), undefined, undefined, ledger, audit, memory);

    const m = mission(`t5_b4_${Math.random().toString(36).slice(2, 6)}`);
    const result = await executor.execute(m, plan(m.taskId));
    assert.equal(result.state.status, "failed");

    const records = await ledger.read(m.taskId);
    assert.equal(records[0].phase, "execution");
    assert.equal(records[0].code, "execution_failed");
    assert.ok(records[0].message.includes("[REDACTED]"), `record must be redacted, got: ${records[0].message}`);
    assert.ok(!records[0].message.includes(FAKE_KEY), "failure record must not contain the key");

    const entries = await audit.read(m.taskId);
    assert.ok(entries.some((entry) => entry.event === "node_failed"));
    const rawAudit = await readFile(join(root, `${m.taskId}.audit.jsonl`), "utf8");
    assert.ok(!rawAudit.includes(FAKE_KEY), "audit file must not contain the key");

    const memoryEntries = await memory.read(m.taskId);
    assert.ok(memoryEntries.some((entry) => entry.content.includes("فشلت العقدة")));
    assert.ok(!memoryEntries.some((entry) => entry.content.includes(FAKE_KEY)), "memory must not contain the key");

    for (const file of await listFilesUnder(root)) {
      const content = await readFile(file, "utf8");
      assert.ok(!content.includes(FAKE_KEY), `no persisted artifact may contain the key: ${file}`);
    }
  });
});

// ===========================================================================
// C. Doctor checks
// ===========================================================================
describe("Phase 5 — C. doctor reliability checks", () => {
  it("C1. doctor on a clean root reports the reliability checks as green", async (t) => {
    const root = await doctorFixture();
    t.after(() => rm(root, { recursive: true, force: true }));
    const checks = await runDoctor(root);
    const wiring = checks.find((check) => check.name === "Reliability layer");
    const integrity = checks.find((check) => check.name === "Audit integrity");
    assert.ok(wiring, "wiring check present");
    assert.ok(integrity, "integrity check present");
    assert.equal(wiring!.ok, true, wiring!.message);
    assert.equal(integrity!.ok, true, integrity!.message);
    assert.ok(checks.every((check) => check.ok), "all checks green on a clean root");
  });

  it("C2. doctor detects a tampered audit chain and fails without printing the tampered payload", async (t) => {
    const root = await doctorFixture();
    t.after(() => rm(root, { recursive: true, force: true }));
    const trail = new AuditTrail(join(root, "workspace"));
    await trail.append({ level: "info", event: "mission_started", taskId: "t5_tampered", data: { objective: "x" } });
    await writeFile(join(root, "workspace", "t5_tampered.audit.jsonl"), "{\"seq\":99,\"event\":\"forged\",\"data\":{}}\n", { flag: "a" });

    const checks = await runDoctor(root);
    const integrity = checks.find((check) => check.name === "Audit integrity")!;
    assert.equal(integrity.ok, false, "tampering must be detected");
    assert.ok(!integrity.message.includes("forged"), "the message must not echo the tampered payload");
    assert.ok(!checks.every((check) => check.ok), "doctor must not be fully green on tamper");
  });

  it("C3. doctor verifies audit chains produced by a production mission", async (t) => {
    const root = await doctorFixture();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(join(root, "workspace"));
    const m = mission(`t5_c3_${Math.random().toString(36).slice(2, 6)}`);
    await system.executor.execute(m, plan(m.taskId));

    const checks = await runDoctor(root);
    const integrity = checks.find((check) => check.name === "Audit integrity")!;
    assert.equal(integrity.ok, true, integrity.message);
    assert.match(integrity.message, /1 سجل تدقيق/u);
    assert.match(integrity.message, /سليمة/u);
  });
});

// ===========================================================================
// D. CLI surface
// ===========================================================================
describe("Phase 5 — D. CLI reliability surface", () => {
  it("D1. CLI task writes production reliability artifacts; audit verifies", async (t) => {
    const cwd = await freshRoot();
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const { stdout, code } = await cliRun(cwd, ["task", "اكتب تقريرا قصيرا عن خطة اختبار محلية"]);
    assert.equal(code, 0, stdout);
    assert.ok(stdout.includes("مكتمل"), stdout);

    const workspace = join(cwd, "workspace");
    const files = await readdir(workspace);
    const auditFiles = files.filter((file) => file.endsWith(".audit.jsonl"));
    assert.ok(auditFiles.length === 1, `exactly one audit file expected, got: ${files.join(", ")}`);
    const taskId = auditFiles[0].replace(/\.audit\.jsonl$/u, "");
    assert.ok(files.includes(taskId), "task dir exists");
    const trail = new AuditTrail(workspace);
    assert.equal(await trail.verify(taskId), true);
  });

  it("D2. CLI status <taskId> surfaces audit integrity and failure/memory summary", async (t) => {
    const cwd = await freshRoot();
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await cliRun(cwd, ["task", "اكتب تقريرا قصيرا عن خطة اختبار محلية"]);
    const workspace = join(cwd, "workspace");
    const taskId = (await readdir(workspace)).find((file) => file.endsWith(".audit.jsonl"))!.replace(/\.audit\.jsonl$/u, "");

    const { stdout, code } = await cliRun(cwd, ["status", taskId]);
    assert.equal(code, 0, stdout);
    assert.match(stdout, /الموثوقية:/u);
    assert.match(stdout, /تدقيق \d+ حدث/u);
    assert.match(stdout, /سلسلة سليمة/u);
    assert.match(stdout, /فشل مسجل 0/u);
    assert.match(stdout, /ذاكرة \d+ إدخال/u);
  });

  it("D3. status of a task with corrupted state reports honestly and keeps the reliability line", async (t) => {
    const cwd = await freshRoot();
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await cliRun(cwd, ["task", "اكتب تقريرا قصيرا عن خطة اختبار محلية"]);
    const workspace = join(cwd, "workspace");
    const taskId = (await readdir(workspace)).find((file) => file.endsWith(".audit.jsonl"))!.replace(/\.audit\.jsonl$/u, "");
    await writeFile(join(workspace, taskId, "state.json"), "{broken json", "utf8");

    const { stdout, code } = await cliRun(cwd, ["status", taskId]);
    assert.equal(code, 1, stdout);
    assert.ok(stdout.includes("غير قابلة للقراءة"), stdout);
    assert.match(stdout, /الموثوقية:/u);
    assert.match(stdout, /سلسلة سليمة/u);
  });
});

// ===========================================================================
// E. Backward compatibility of execution semantics
// ===========================================================================
describe("Phase 5 — E. production execution semantics unchanged", () => {
  it("E1. production missions run without evaluation/recovery side effects (opt-in only)", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    const m = mission(`t5_e1_${Math.random().toString(36).slice(2, 6)}`);
    const result = await system.executor.execute(m, plan(m.taskId));
    assert.equal(result.state.status, "completed");

    const events = (await new AuditTrail(root).read(m.taskId)).map((entry) => entry.event);
    assert.ok(!events.includes("node_evaluated"), "no evaluation without the opt-in option");
    assert.ok(!events.includes("recovery_attempted"), "no recovery without the opt-in option");
  });

  it("E2. production reliability files never shadow task-dir ownership (task dirs intact)", async (t) => {
    const root = await freshRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const system = createPhase1System(root);
    const m = mission(`t5_e2_${Math.random().toString(36).slice(2, 6)}`);
    await system.executor.execute(m, plan(m.taskId));
    const taskDir = join(root, m.taskId);
    for (const sub of ["artifacts", "evidence", "traces", "reports", "checkpoints"]) {
      assert.ok((await readdir(join(taskDir, sub))).length >= 0, `${sub} dir present`);
    }
    assert.ok((await readdir(join(taskDir, "traces"))).some((f) => f.endsWith(".jsonl")), "trace file inside the task dir");
  });
});
