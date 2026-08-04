/**
 * AI OS Desktop — service layer tests (headless, no Electron).
 *
 * Verifies real behavior against the real Core on a real filesystem:
 * startup, status, task creation (complete + ambiguous intake), task
 * execution, task failure (unavailable provider), streaming contract,
 * provider/model/quota/audit/memory/failure views, Doctor mapping,
 * corrupted-state handling.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { DesktopService, quotaView } from "../service/appService.ts";
import { dispatch } from "../ipc/handlers.ts";
import { AppError } from "../ipc/contracts.ts";
import { LocalModelsManager, DEFAULT_LOCAL_RUNTIMES } from "../../src/core/localModels.ts";

let ROOT_COUNTER = 0;

async function freshRoot(): Promise<string> {
  ROOT_COUNTER += 1;
  const root = join(tmpdir(), `aios_desktop_${Date.now().toString(36)}_${ROOT_COUNTER}`);
  await mkdir(root, { recursive: true });
  return root;
}

async function service(phase: "phase1" | "phase2" = "phase2"): Promise<DesktopService> {
  const s = new DesktopService(await freshRoot(), phase);
  await s.start();
  return s;
}

describe("desktop service — startup & status", () => {
  it("starts and reports app info with real versions and root", async () => {
    const s = await service();
    const info = await s.getAppInfo("43.0.0", "24.0.0");
    assert.equal(info.appName, "AI OS Desktop");
    assert.equal(info.root, s.root);
    assert.equal(info.phase, "phase2");
    assert.ok(info.version.length > 0);
    assert.equal(info.electron, "43.0.0");
  });

  it("system status uses real Core data: tasks and providers from the workspace", async () => {
    const s = await service();
    const status = await s.getSystemStatus();
    assert.equal(status.health, "healthy");
    assert.ok(Array.isArray(status.tasks));
    assert.ok(status.providers.length >= 6, "mock + real providers registered");
    assert.ok(status.providers.some((p) => p.providerId === "mock-openai"));
    assert.ok(status.providers.some((p) => p.providerId === "gemini"));
    assert.equal(typeof status.generatedAt, "string");
  });

  it("status reports a failed task with degraded per-task health (workspace health stays healthy)", async () => {
    const s = await service();
    const taskId = "task_failed1";
    await mkdir(join(s.root, taskId), { recursive: true });
    await writeFile(
      join(s.root, taskId, "state.json"),
      JSON.stringify({ taskId, status: "failed", currentNodeId: null, completedNodeIds: [], failedNodeIds: [], approvals: [], routeHistory: [], inFlight: null, warnings: [], updatedAt: new Date().toISOString() }),
      "utf8"
    );
    const status = await s.getSystemStatus();
    assert.equal(status.health, "healthy");
    const failed = status.tasks.find((t) => t.taskId === taskId);
    assert.ok(failed, "failed task appears in the status report");
    assert.equal(failed.status, "failed");
    assert.equal(failed.health, "degraded");
  });
});

describe("desktop service — task creation & execution", () => {
  it("createTask with a specific objective completes immediately (no questions)", async () => {
    const s = await service();
    const created = await s.createTask({ objective: "اكتب ملخصا من 3 أسطر عن فوائد الاختبارات المحلية" });
    assert.equal(created.complete, true);
    assert.ok(created.mission);
    assert.equal(created.questions.length, 0);
    assert.match(created.mission!.taskId, /^task_/u);
  });

  it("createTask with an ambiguous objective returns intake questions", async () => {
    const s = await service();
    const created = await s.createTask({ objective: "حسناً" });
    assert.equal(created.complete, false);
    assert.equal(created.mission, null);
    assert.ok(created.questions.length > 0);
  });

  it("startTask executes a mission through the Core and completes", async () => {
    const s = await service();
    const result = await s.startTask({ objective: "اكتب ملخصا من 3 أسطر عن فوائد الاختبارات المحلية" });
    assert.equal(result.status, "completed");
    assert.match(result.taskId, /^task_/u);
    assert.ok(result.report !== null && result.report !== undefined);
  });

  it("startTask failure path: all providers unavailable => failed status, no crash", async () => {
    const s = await service("phase1");
    const system = (s as unknown as { requireSystem(): { providers: Array<{ unavailable: boolean }> } }).requireSystem();
    for (const provider of system.providers) {
      if ("unavailable" in provider) (provider as { unavailable: boolean }).unavailable = true;
    }
    const result = await s.startTask({ objective: "اكتب ملخصا قصيرا عن اختبارات الفشل" });
    assert.equal(result.status, "failed");
    const detail = await s.getTask(result.taskId);
    assert.equal(detail.state.status, "failed");
  });

  it("task lifecycle: getTask reflects the authoritative persisted state", async () => {
    const s = await service();
    const created = await s.createTask({ objective: "اكتب ملخصا قصيرا عن اختبارات الواجهات" });
    const before = await s.getTask(created.mission!.taskId);
    assert.equal(before.exists, false, "createTask validates intake only; nothing persists until execution");
    assert.equal(before.corrupted, false);
    const result = await s.startTask({ objective: "اكتب ملخصا قصيرا عن اختبارات الواجهات" });
    const after = await s.getTask(result.taskId);
    assert.equal(after.exists, true);
    assert.equal(after.state.status, "completed");
    assert.equal(after.derived.status, "completed");
  });

  it("getTask on a missing task returns exists=false (no throw)", async () => {
    const s = await service();
    const detail = await s.getTask("task_does_not_exist_1");
    assert.equal(detail.exists, false);
    assert.equal(detail.corrupted, false);
  });

  it("getTask on a corrupted state reports corrupted, never crashes", async () => {
    const s = await service();
    const taskId = "task_corrupt1";
    await mkdir(join(s.root, taskId), { recursive: true });
    await writeFile(join(s.root, taskId, "state.json"), "{ not json at all", "utf8");
    const detail = await s.getTask(taskId);
    assert.equal(detail.exists, true);
    assert.equal(detail.corrupted, true);
    assert.equal(detail.derived.status, "corrupted");
  });

  it("listTasks is bounded and contains executed tasks", async () => {
    const s = await service();
    await s.startTask({ objective: "اكتب ملخصا قصيرا عن اختبارات المهام" });
    const tasks = await s.listTasks();
    assert.ok(tasks.length >= 1);
    assert.ok(tasks.every((t) => t.taskId.startsWith("task_")));
  });
});

describe("desktop service — views", () => {
  it("providers view never contains secret material", async () => {
    const s = await service();
    const providers = await s.listProviders();
    const json = JSON.stringify(providers);
    assert.ok(providers.length >= 6);
    assert.ok(!/(sk-|AIza|Bearer|authorization|api[_-]?key["']?\s*[:=])/iu.test(json), "no secret shapes in provider view");
    assert.ok(providers.every((p) => typeof p.credentialPresent === "boolean"));
  });

  it("models view lists the real catalog with capabilities", async () => {
    const s = await service();
    const models = await s.listModels();
    assert.ok(models.length >= 7);
    const strong = models.find((m) => m.modelId === "mock-openai-strong");
    assert.ok(strong);
    assert.ok(strong.contextWindow > 0);
    assert.ok(Array.isArray(strong.capabilities));
  });

  it("quota view shows UNKNOWN rather than fabricated numbers", async () => {
    const s = await service();
    const quota = await s.listQuota();
    const gemini = quota.find((q) => q.providerId === "gemini");
    assert.ok(gemini);
    assert.equal(gemini.known, false);
    assert.equal(gemini.source, "UNKNOWN");
    assert.equal(gemini.remainingRequests, null);
    assert.equal(gemini.requestsLimit, null);
    assert.equal(gemini.tokensLimit, null);
    assert.equal(gemini.resetAt, null);
  });

  it("quotaView maps a real snapshot to limits without inventing anything", () => {
    const known = quotaView("mock-openai", {
      source: "mock",
      rpmRemaining: 40,
      tpmRemaining: 5000,
      rpmLimit: 100,
      tpmLimit: 10000,
      resetAt: "2026-08-04T00:00:00.000Z",
    });
    assert.equal(known.known, true);
    assert.equal(known.source, "mock");
    assert.equal(known.remainingRequests, 40);
    assert.equal(known.requestsLimit, 100);
    assert.equal(known.remainingTokens, 5000);
    assert.equal(known.tokensLimit, 10000);
    assert.equal(known.resetAt, "2026-08-04T00:00:00.000Z");

    const absent = quotaView("gemini", null);
    assert.equal(absent.known, false);
    assert.equal(absent.source, "UNKNOWN");
    assert.equal(absent.remainingRequests, null);
    assert.equal(absent.requestsLimit, null);
    assert.equal(absent.resetAt, null);

    const partial = quotaView("gemini", { source: "api", rpmRemaining: 1 });
    assert.equal(partial.known, true);
    assert.equal(partial.requestsLimit, null);
  });

  it("audit read returns entries with a real integrity verdict", async () => {
    const s = await service();
    const result = await s.startTask({ objective: "اكتب ملخصا قصيرا عن سجلات التدقيق" });
    const view = await s.readAudit(result.taskId, 50);
    assert.ok(["VALID", "INVALID", "UNAVAILABLE"].includes(view.integrity));
    if (view.integrity !== "UNAVAILABLE") {
      assert.ok(view.entries.length > 0);
      assert.ok(view.entries.some((e) => e.taskId === result.taskId));
    }
  });

  it("memory read returns entries with digest and integrity for a task with memory", async () => {
    const s = await service();
    const result = await s.startTask({ objective: "اكتب ملخصا قصيرا عن الذاكرة في الأنظمة" });
    const view = await s.readMemory(result.taskId);
    assert.ok(["VALID", "INVALID", "UNAVAILABLE"].includes(view.integrity));
    if (view.integrity !== "UNAVAILABLE") {
      assert.ok(typeof view.digest === "string");
    }
  });

  it("failures view returns records (empty or real) with integrity", async () => {
    const s = await service();
    const view = await s.listFailures();
    assert.ok(Array.isArray(view.records));
    assert.ok(["VALID", "INVALID", "UNAVAILABLE"].includes(view.integrity));
  });

  it("doctor maps Core checks to PASS/FAIL views", async () => {
    const s = await service();
    const checks = await s.runDoctor(false);
    assert.ok(checks.length > 10);
    assert.ok(checks.every((c) => c.result === "PASS" || c.result === "FAIL"));
    assert.ok(checks.some((c) => c.name.includes("Security") || c.name.includes("أمان")));
    assert.ok(checks.every((c) => c.message.length > 0));
  });

  it("doctor strict mode on the real project root passes (read-only, mirrors check:secrets)", async () => {
    const s = new DesktopService(process.cwd(), "phase1");
    const checks = await s.runDoctor(true);
    assert.ok(checks.every((c) => c.ok), "project root must pass strict doctor: " + checks.filter((c) => !c.ok).map((c) => c.name).join(", "));
  });
});

describe("desktop service — Core streaming contract", () => {
  it("mock provider stream() produces incremental events through the Core contract", async () => {
    const s = await service();
    const system = (s as unknown as { requireSystem(): { providers: { providerId: string; stream?: (req: unknown, onEvent: (e: unknown) => void) => Promise<unknown> }[] } }).requireSystem();
    const mock = system.providers.find((p) => p.providerId === "mock-openai");
    assert.ok(mock);
    assert.equal(typeof mock.stream, "function");
    const events: unknown[] = [];
    const result = await mock.stream!(
      { taskId: "t", nodeId: "n", modelId: "mock-openai-cheap", inputTokens: 10, outputTokens: 10, prompt: "stream me", systemPrompt: undefined },
      (event) => { events.push(event); }
    );
    assert.ok(events.length > 0, "stream produced events");
    assert.ok(result && typeof result === "object");
  });
});

describe("desktop service — error classification", () => {
  it("throws NOT_FOUND for missing audit/memory targets", async () => {
    const s = await service();
    await assert.rejects(async () => s.readAudit("task_missing_1", 10), (error: unknown) => error instanceof AppError && error.code === "NOT_FOUND");
    await assert.rejects(async () => s.readMemory("task_missing_1"), (error: unknown) => error instanceof AppError && error.code === "NOT_FOUND");
  });

  it("classifies secret-bearing provider errors through AppError with redaction", async () => {
    const s = await service();
    const raw = new Error("provider_unavailable:mock-x sk-abcdefghijklmnopqrstuvwxyz123");
    const classified = await import("../ipc/contracts.ts").then((c) => c.classifyError(raw));
    assert.ok(classified instanceof AppError);
    assert.ok(!classified.message.includes("sk-abcdefghijklmnopqrstuvwxyz123"), "classified message must be redacted");
  });
});

describe("desktop service — Windows paths", () => {
  it("handles a project root with spaces and Unicode, and Arabic/emoji objectives end-to-end", async () => {
    const root = join(tmpdir(), `aios wïndows-تجربة ${Date.now().toString(36)}`);
    await mkdir(root, { recursive: true });
    const s = new DesktopService(root, "phase1");
    await s.start();
    const objective = "اكتب ملخصا قصيرا عن المسارات على ويندوز 🪟 مع علامات ترقيم:؛،";
    const result = await s.startTask({ objective });
    assert.equal(result.status, "completed");
    const detail = await s.getTask(result.taskId);
    assert.equal(detail.exists, true);
    assert.equal(detail.state.status, "completed");
    const audit = await s.readAudit(result.taskId, 10);
    assert.ok(["VALID", "INVALID"].includes(audit.integrity));
    const memory = await s.readMemory(result.taskId);
    assert.ok(memory.entries.length >= 0);
    const status = await s.getSystemStatus();
    assert.ok(status.tasks.some((t) => t.taskId === result.taskId));
    await rm(root, { recursive: true, force: true });
  });

  it("survives an objective near the IPC limit (4000 chars) without truncation errors", async () => {
    const s = await service();
    const objective = "ك ".repeat(1500).trim().slice(0, 3999);
    const result = await s.startTask({ objective });
    assert.equal(result.status, "completed");
  });
});

describe("desktop service — lifecycle", () => {
  it("start() is idempotent and a second start does not rebuild state", async () => {
    const s = new DesktopService(await freshRoot(), "phase2");
    await s.start();
    await s.start();
    const info = await s.getAppInfo();
    assert.equal(info.phase, "phase2");
  });

  it("startup with corrupted private state is tolerated (Core resilience); pre-start dispatch fails cleanly", async () => {
    const root = await freshRoot();
    await mkdir(join(root, "private"), { recursive: true });
    await writeFile(join(root, "private", "accounts.local.json"), "{ broken json", "utf8");
    const s = new DesktopService(root, "phase2");
    await s.start();
    assert.ok(true, "start() must tolerate corrupted private/accounts.local.json");

    const beforeStart = new DesktopService(await freshRoot(), "phase2");
    const outcome = await dispatch(beforeStart, "system.status", {});
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.equal(outcome.error.code, "INTERNAL");
      assert.ok(outcome.error.message.length > 0);
    }
  });

  it("an interrupted in-flight task is surfaced as a warning, never fabricated as healthy", async () => {
    const s = await service();
    const taskId = "task_interrupted1";
    await mkdir(join(s.root, taskId), { recursive: true });
    const stale = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await writeFile(
      join(s.root, taskId, "state.json"),
      JSON.stringify({ taskId, status: "running", currentNodeId: "n1", completedNodeIds: [], failedNodeIds: [], approvals: [], routeHistory: [], inFlight: { nodeId: "n1", modelId: "mock-openai-cheap", startedAt: stale }, warnings: [], updatedAt: new Date().toISOString() }),
      "utf8"
    );
    const status = await s.getSystemStatus();
    assert.equal(status.health, "degraded");
    assert.ok(status.warnings.some((w) => w.includes("متقطعة")));
  });

  it("failures view integrity is VALID when failure records exist, UNAVAILABLE when empty", async () => {
    const empty = await service();
    const emptyView = await empty.listFailures();
    assert.equal(emptyView.integrity, "UNAVAILABLE");
    assert.equal(emptyView.records.length, 0);

    const failed = await service("phase1");
    const system = (failed as unknown as { requireSystem(): { providers: Array<{ unavailable: boolean }> } }).requireSystem();
    for (const provider of system.providers) {
      if ("unavailable" in provider) (provider as { unavailable: boolean }).unavailable = true;
    }
    const result = await failed.startTask({ objective: "اكتب ملخصا قصيرا عن اختبارات الفشل" });
    assert.equal(result.status, "failed");
    const view = await failed.listFailures();
    assert.ok(view.records.length >= 1, "failure records exist after a failed task");
    assert.equal(view.integrity, "VALID");
  });
});

describe("desktop service — agent system", () => {
  function agentInput(overrides: Partial<{
    name: string;
    role: string;
    model: string;
    temperature: number;
    contextWindow: number;
    maxTokens: number;
    enabled: boolean;
    skills: string[];
  }> = {}) {
    return {
      name: "Test Agent",
      role: "coder",
      model: "gemini-2.5-pro",
      temperature: 0.7,
      contextWindow: 64000,
      maxTokens: 2048,
      enabled: true,
      skills: [],
      ...overrides,
    };
  }

  async function svc(): Promise<DesktopService> {
    const s = new DesktopService(await freshRoot(), "phase2");
    await s.start();
    return s;
  }

  it("agent CRUD round-trip through persisted agents.json", async () => {
    const s = await svc();
    // list empty
    const empty = await s.listAgents();
    assert.equal(empty.agents.length, 0);
    // register
    const created = await s.registerAgent(agentInput({
      name: "Test Agent",
      role: "coder",
      model: "gemini-2.5-pro",
      description: "A test agent",
      systemPrompt: "You are a test agent",
      temperature: 0.5,
      contextWindow: 64000,
      maxTokens: 2048,
      enabled: true,
      skills: ["coding", "testing"],
    }));
    assert.ok(created.id.startsWith("agent_"));
    assert.equal(created.name, "Test Agent");
    assert.equal(created.role, "coder");
    assert.equal(created.model, "gemini-2.5-pro");
    assert.equal(created.enabled, true);
    // list includes it
    const list = await s.listAgents();
    assert.equal(list.agents.length, 1);
    // get
    const got = await s.getAgent(created.id);
    assert.equal(got.id, created.id);
    // update
    const updated = await s.updateAgent(created.id, { enabled: false, temperature: 0.8 });
    assert.equal(updated.enabled, false);
    assert.equal(updated.temperature, 0.8);
    // delete
    const deleted = await s.deleteAgent(created.id);
    assert.equal(deleted.deleted, true);
    // list empty again
    const list2 = await s.listAgents();
    assert.equal(list2.agents.length, 0);
  });

  it("agent registration validates against model registry (rejects unknown model)", async () => {
    const s = await svc();
    await assert.rejects(
      async () => s.registerAgent(agentInput({ model: "nonexistent-model-xyz" })),
      (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED"
    );
  });

  it("workflow CRUD and execute/cancel", async () => {
    const s = await svc();
    // need an agent first
    const agent = await s.registerAgent(agentInput({ name: "WF Agent" }));
    // create workflow
    const wf = await s.createWorkflow({
      name: "Test Workflow",
      description: "A test",
      steps: [
        { stepId: "s1", agentId: agent.id, title: "Step 1", task: "Do A" },
        { stepId: "s2", agentId: agent.id, title: "Step 2", task: "Do B", dependsOn: ["s1"] },
      ],
    });
    assert.ok(wf.workflow.workflowId.startsWith("workflow_"));
    assert.equal(wf.workflow.steps.length, 2);
    assert.equal(wf.workflow.steps[1].dependencies, ["s1"]);
    // get
    const got = await s.getWorkflow(wf.workflow.workflowId);
    assert.equal(got.workflowId, wf.workflow.workflowId);
    // list
    const list = await s.listWorkflows();
    assert.ok(list.workflows.some((w) => w.workflowId === wf.workflow.workflowId));
    // execute
    const executed = await s.executeWorkflow(wf.workflow.workflowId);
    assert.equal(executed.workflow.status, "running");
    // cancel
    const cancelled = await s.cancelWorkflow(wf.workflow.workflowId);
    assert.equal(cancelled.workflow.status, "cancelled");
  });

  it("workflow execute validates DAG (rejects cycles)", async () => {
    const s = await svc();
    const agent = await s.registerAgent(agentInput({ name: "WF Agent" }));
    // cycle: s1 depends on s2, s2 depends on s1
    await assert.rejects(
      async () => s.createWorkflow({
        name: "Cycle WF",
        steps: [
          { stepId: "s1", agentId: agent.id, title: "S1", task: "A", dependsOn: ["s2"] },
          { stepId: "s2", agentId: agent.id, title: "S2", task: "B", dependsOn: ["s1"] },
        ],
      }),
      (error: unknown) => error instanceof AppError && error.code === "VALIDATION_FAILED"
    );
  });

  it("task:events returns workflow events from TaskObserver", async () => {
    const s = await svc();
    const agent = await s.registerAgent(agentInput({ name: "Event Agent" }));
    const wf = await s.createWorkflow({
      name: "Event WF",
      steps: [{ stepId: "s1", agentId: agent.id, title: "Step", task: "Do it" }],
    });
    await s.executeWorkflow(wf.workflow.workflowId);
    const events = await s.taskEvents(wf.workflow.workflowId);
    assert.ok(Array.isArray(events.events));
    assert.ok(events.events.length > 0);
    assert.ok(events.events.some((e) => e.type === "started"));
  });

  it("task:stats returns aggregate stats from TaskObserver", async () => {
    const s = await svc();
    const stats = await s.taskStats();
    assert.ok(typeof stats.totalEvents === "number");
    assert.ok(typeof stats.byType === "object");
    assert.ok(typeof stats.byTask === "object");
  });
});

describe("desktop service — local models", () => {
  function fakeFetch(handlers: Record<string, () => Response | Promise<Response>>): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const handler = handlers[url];
      if (!handler) return new Response("not found", { status: 404 });
      return await handler();
    }) as typeof fetch;
  }

  function jsonResponse(data: unknown): Response {
    return new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
  }

  function ndjsonResponse(lines: unknown[]): Response {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const line of lines) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
        controller.close();
      },
    });
    return new Response(body, { status: 200 });
  }

  async function serviceWith(manager: LocalModelsManager): Promise<DesktopService> {
    const s = new DesktopService(await freshRoot(), "phase2", manager);
    await s.start();
    return s;
  }

  it("health reports runtimes honestly: running, http error, unreachable", async () => {
    const manager = new LocalModelsManager(
      DEFAULT_LOCAL_RUNTIMES,
      fakeFetch({
        "http://localhost:11434/api/tags": () => jsonResponse({ models: [{ name: "llama3.3:8b", size: 5e9, modified_at: "2026-01-01T00:00:00Z" }] }),
        "http://localhost:1234/v1/models": () => new Response("boom", { status: 500 }),
      })
    );
    const s = await serviceWith(manager);
    const health = await s.localModelHealth();
    const ollama = health.find((h) => h.runtimeId === "ollama");
    const lmstudio = health.find((h) => h.runtimeId === "lmstudio");
    assert.ok(ollama);
    assert.equal(ollama.running, true);
    assert.equal(ollama.modelCount, 1);
    assert.ok(lmstudio);
    assert.equal(lmstudio.running, false);
    assert.equal(lmstudio.detail, "http_500");

    const offline = new LocalModelsManager(DEFAULT_LOCAL_RUNTIMES, () => {
      throw new Error("connection refused");
    });
    const s2 = await serviceWith(offline);
    const all = await s2.localModelHealth();
    for (const runtime of all) {
      assert.equal(runtime.running, false);
      assert.equal(runtime.detail, "unreachable");
    }
  });

  it("listLocalModels returns installed models from reachable runtimes and skips offline ones", async () => {
    const manager = new LocalModelsManager(
      DEFAULT_LOCAL_RUNTIMES,
      fakeFetch({
        "http://localhost:11434/api/tags": () =>
          jsonResponse({
            models: [
              { name: "llama3.3:8b", size: 5_000_000_000, modified_at: "2026-01-01T00:00:00Z" },
              { name: "qwen2.5-coder:7b", size: 4_500_000_000, modified_at: "2026-02-01T00:00:00Z" },
            ],
          }),
      })
    );
    const s = await serviceWith(manager);
    const models = await s.listLocalModels();
    assert.equal(models.length, 2);
    assert.equal(models[0].name, "llama3.3:8b");
    assert.equal(models[0].runtimeId, "ollama");
    assert.equal(models[0].sizeBytes, 5_000_000_000);
    assert.ok(models.every((m) => m.runtimeId === "ollama"), "offline lmstudio contributes nothing");
  });

  it("pull lifecycle: start returns immediately, progress reaches done with 100%", async () => {
    const manager = new LocalModelsManager(
      DEFAULT_LOCAL_RUNTIMES,
      fakeFetch({
        "http://localhost:11434/api/pull": () =>
          ndjsonResponse([
            { status: "pulling manifest" },
            { status: "downloading", completed: 30, total: 100 },
            { status: "downloading", completed: 80, total: 100 },
            { status: "success" },
          ]),
      })
    );
    const s = await serviceWith(manager);
    const started = await s.pullLocalModel("llama3.3");
    assert.equal(started.started, true);
    let progress = await s.pullLocalModelProgress("llama3.3");
    for (let i = 0; i < 100 && progress && progress.status === "downloading"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      progress = await s.pullLocalModelProgress("llama3.3");
    }
    assert.ok(progress, "pull session exists");
    assert.equal(progress?.status, "done");
    assert.equal(progress?.percent, 100);
  });

  it("a second pull of the same model is refused; missing names return null progress", async () => {
    const manager = new LocalModelsManager(DEFAULT_LOCAL_RUNTIMES, fakeFetch({}));
    const s = await serviceWith(manager);
    const first = await s.pullLocalModel("llama3.3");
    assert.equal(first.started, true);
    const second = await s.pullLocalModel("llama3.3");
    assert.equal(second.started, false);
    assert.equal(second.session, first.session, "duplicate pull returns the existing session");
    assert.equal(await s.pullLocalModelProgress("never-pulled"), null);
  });

  it("deleteModel removes a model and reports honest failures when the runtime is unreachable", async () => {
    const manager = new LocalModelsManager(
      DEFAULT_LOCAL_RUNTIMES,
      fakeFetch({
        "http://localhost:11434/api/delete": () => jsonResponse({ status: "success" }),
      })
    );
    const s = await serviceWith(manager);
    const deleted = await s.deleteLocalModel("llama3.3");
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.message, "ok");

    const offline = new LocalModelsManager(DEFAULT_LOCAL_RUNTIMES, () => {
      throw new Error("connection refused");
    });
    const s2 = await serviceWith(offline);
    const failed = await s2.deleteLocalModel("llama3.3");
    assert.equal(failed.deleted, false);
    assert.equal(failed.message, "unreachable");
  });
});
