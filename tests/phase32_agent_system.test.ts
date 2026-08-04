import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserAgentRegistry } from "../src/core/agentRegistry.ts";
import type { Agent } from "../src/core/agentRegistry.ts";
import { AgentOrchestrator, makeCoreStepRunner, defaultStepRunner } from "../src/core/agentOrchestrator.ts";
import type { StepRunner, WorkflowDefinition } from "../src/core/agentOrchestrator.ts";
import { AgentGraph, graphFromSteps, GRAPH_LAYOUT } from "../src/core/agentGraph.ts";
import { TaskObserver, TASK_EVENT_TYPES } from "../src/core/taskObserver.ts";
import { createPhase1System, createPhase2System } from "../src/core/system.ts";

const META_DIR = ".ai-os";

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "aios-phase32-"));
  mkdirSync(join(dir, META_DIR), { recursive: true });
  return dir;
}

function agentInput(overrides: Partial<Agent> = {}): Omit<Agent, "id" | "createdAt" | "updatedAt"> & { id?: string } {
  return {
    id: "agent_test_coder",
    name: "Test Coder",
    description: "Writes scoped code changes",
    role: "coder",
    model: "mock-gemini-pro",
    skills: ["typescript"],
    tools: [],
    permissions: ["implement"],
    contextWindow: 200_000,
    maxTokens: 4096,
    temperature: 0.2,
    systemPrompt: "You write clean, minimal code.",
    enabled: true,
    ...overrides,
  };
}

const alwaysTrueModel: (modelId: string) => boolean = () => true;
const knownModel: (modelId: string) => boolean = (modelId) => modelId === "mock-gemini-pro";

async function freshRegistry(overrides: Partial<Agent> = {}, modelLookup: ((modelId: string) => boolean) | null = knownModel): Promise<UserAgentRegistry> {
  const root = tempRoot();
  const registry = new UserAgentRegistry(join(root, "agents.json"), modelLookup);
  await registry.load();
  await registry.register(agentInput(overrides));
  return registry;
}

/* ------------------------------------------------------------------ */
/* 3.2.1 — UserAgentRegistry                                           */
/* ------------------------------------------------------------------ */

test("UserAgentRegistry: register returns a defensive copy and stores the agent", async () => {
  const registry = await freshRegistry();
  assert.equal(registry.size, 1);
  const stored = registry.get("agent_test_coder")!;
  assert.equal(stored.name, "Test Coder");
  assert.equal(stored.role, "coder");
  assert.match(stored.createdAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(stored.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(stored.skills, ["typescript"]);
});

test("UserAgentRegistry: auto-generates an id when omitted", async () => {
  const registry = new UserAgentRegistry(join(tempRoot(), "agents.json"), alwaysTrueModel);
  await registry.load();
  const agent = await registry.register(agentInput({ id: undefined }));
  assert.match(agent.id, /^agent_[A-Za-z0-9_-]+$/u);
  assert.ok(registry.has(agent.id));
});

test("UserAgentRegistry: fail-closed validation rejects bad input", async () => {
  const registry = new UserAgentRegistry(join(tempRoot(), "agents.json"), alwaysTrueModel);
  await registry.load();
  await assert.rejects(() => registry.register(agentInput({ id: "bad id!" })), /must match/u);
  await assert.rejects(() => registry.register(agentInput({ name: "  " })), /non-empty/u);
  await assert.rejects(() => registry.register(agentInput({ role: "manager" as never })), /must be one of/u);
  await assert.rejects(() => registry.register(agentInput({ model: "" })), /non-empty/u);
  await assert.rejects(() => registry.register(agentInput({ temperature: 3 })), /between 0 and 2/u);
  await assert.rejects(() => registry.register(agentInput({ contextWindow: -5 })), /positive integer/u);
  await assert.rejects(() => registry.register(agentInput({ maxTokens: 0 })), /positive integer/u);
  assert.equal(registry.size, 0, "no partial writes on invalid input");
});

test("UserAgentRegistry: validates model existence against the model lookup", async () => {
  const known = new Set(["mock-gemini-pro"]);
  const registry = new UserAgentRegistry(join(tempRoot(), "agents.json"), (modelId) => known.has(modelId));
  await registry.load();
  await assert.rejects(() => registry.register(agentInput({ model: "model-that-does-not-exist" })), /not found/u);
  const ok = await registry.register(agentInput({ id: "agent_known_model" }));
  assert.equal(ok.model, "mock-gemini-pro");
});

test("UserAgentRegistry: returns defensive copies (arrays cannot be mutated)", async () => {
  const registry = await freshRegistry();
  const first = registry.get("agent_test_coder")!;
  first.skills.push("hacked");
  first.tools.push("hacked");
  assert.deepEqual(registry.get("agent_test_coder")!.skills, ["typescript"]);
  assert.deepEqual(registry.list()[0].permissions, ["implement"]);
});

test("UserAgentRegistry: update merges fields, bumps updatedAt and persists", async () => {
  const registry = await freshRegistry();
  const before = registry.get("agent_test_coder")!;
  const updated = await registry.update("agent_test_coder", { name: "Renamed", temperature: 0.7, skills: ["go"] });
  assert.equal(updated.name, "Renamed");
  assert.equal(updated.temperature, 0.7);
  assert.equal(updated.role, "coder", "unrelated fields preserved");
  assert.ok(updated.updatedAt >= before.updatedAt);
  await assert.rejects(() => registry.update("agent_test_coder", { model: "nope" }), /not found/u);
  await assert.rejects(() => registry.update("agent_ghost", { name: "x" }), /غير موجود/u);
});

test("UserAgentRegistry: delete removes the agent and returns the truth", async () => {
  const registry = await freshRegistry();
  assert.equal(await registry.delete("agent_test_coder"), true);
  assert.equal(registry.size, 0);
  assert.equal(await registry.delete("agent_test_coder"), false);
});

test("UserAgentRegistry: subscribe receives defensive copies on change", async () => {
  const registry = await freshRegistry();
  const seen: string[] = [];
  const unsubscribe = registry.subscribe((agent) => seen.push(agent.name));
  await registry.update("agent_test_coder", { name: "Second" });
  await registry.register(agentInput({ id: "agent_second", name: "Third" }));
  unsubscribe();
  await registry.register(agentInput({ id: "agent_third", name: "Fourth" }));
  assert.deepEqual(seen, ["Second", "Third"]);
});

test("UserAgentRegistry: persists atomically and reloads across instances", async () => {
  const path = join(tempRoot(), "agents.json");
  const first = new UserAgentRegistry(path, alwaysTrueModel);
  await first.load();
  await first.register(agentInput({ id: "agent_persisted", name: "Persisted Agent" }));
  const second = new UserAgentRegistry(path, alwaysTrueModel);
  await second.load();
  assert.equal(second.size, 1);
  assert.equal(second.get("agent_persisted")!.name, "Persisted Agent");
  const onDisk = JSON.parse(readFileSync(path, "utf8")) as { version: number; agents: unknown[] };
  assert.equal(onDisk.version, 1);
  assert.ok(Array.isArray(onDisk.agents));
});

test("UserAgentRegistry: missing file loads empty; corrupted file fails clearly", async () => {
  const root = tempRoot();
  const fresh = new UserAgentRegistry(join(root, "agents.json"), alwaysTrueModel);
  await fresh.load();
  assert.equal(fresh.size, 0);
  const path = join(root, "agents.json");
  await import("node:fs/promises").then((fs) => fs.writeFile(path, "corrupt{", "utf8"));
  const broken = new UserAgentRegistry(path, alwaysTrueModel);
  await assert.rejects(() => broken.load(), /corrupted_agents_json_file/u);
});

test("createPhase2System: exposes the full agent layer additively", async () => {
  const system = createPhase2System(tempRoot());
  assert.ok(system.agentStore instanceof UserAgentRegistry);
  assert.ok(system.agentOrchestrator instanceof AgentOrchestrator);
  assert.ok(system.agentGraph instanceof AgentGraph);
  assert.ok(system.taskObserver instanceof TaskObserver);
  assert.equal(system.agents.size, 8, "phase-19 planner catalog untouched");
});

test("system agentStore: model validation uses the real model registry", async () => {
  const system = createPhase2System(tempRoot());
  const model = system.modelRegistry.getAll()[0];
  assert.ok(model, "phase2 has real models");
  const agent = await system.agentStore.register(agentInput({ id: "agent_sys", model: model.modelId }));
  assert.equal(agent.model, model.modelId);
  await assert.rejects(() => system.agentStore.register(agentInput({ id: "agent_sys2", model: "ghost-model-000" })), /not found/u);
});

/* ------------------------------------------------------------------ */
/* 3.2.2 — AgentOrchestrator                                           */
/* ------------------------------------------------------------------ */

function okRunner(overrides: Partial<Record<string, "ok" | "fail">> = {}): StepRunner {
  return async (step) => {
    if (overrides[step.stepId] === "fail") return { ok: false, error: `simulated failure: ${step.stepId}` };
    return { ok: true, output: `done ${step.stepId}` };
  };
}

function workflowDef(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    name: "Test workflow",
    description: "A test workflow",
    steps: [
      { stepId: "plan", agentId: "agent_plan", title: "Plan", task: "plan the work", kind: "planning" },
      { stepId: "build", agentId: "agent_code", title: "Build", task: "build it", kind: "coding", dependsOn: ["plan"] },
      { stepId: "verify", agentId: "agent_test", title: "Verify", task: "verify it", kind: "testing", dependsOn: ["build"] },
    ],
    ...overrides,
  };
}

test("AgentOrchestrator: createWorkflow validates shape and stores a pending workflow", async () => {
  const orchestrator = new AgentOrchestrator(okRunner());
  const workflow = orchestrator.createWorkflow(workflowDef());
  assert.equal(workflow.status, "pending");
  assert.equal(workflow.steps.length, 3);
  assert.equal(orchestrator.listWorkflows().length, 1);
  assert.equal(orchestrator.getWorkflow(workflow.workflowId)!.name, "Test workflow");
  assert.equal(orchestrator.getWorkflow("workflow_missing"), undefined);
  assert.equal(orchestrator.getActiveWorkflows().length, 0);
});

test("AgentOrchestrator: createWorkflow rejects duplicate ids and unknown deps", () => {
  const orchestrator = new AgentOrchestrator(okRunner());
  assert.throws(() => orchestrator.createWorkflow(workflowDef({ name: "  " })), /non-empty/u);
  assert.throws(() => orchestrator.createWorkflow(workflowDef({ steps: [] })), /at least one step/u);
  assert.throws(() =>
    orchestrator.createWorkflow(workflowDef({ steps: [{ stepId: "a", agentId: "x", title: "A", task: "t" }, { stepId: "a", agentId: "y", title: "B", task: "u" }] })),
    /duplicate stepId/u
  );
  assert.throws(() =>
    orchestrator.createWorkflow(workflowDef({ steps: [{ stepId: "a", agentId: "x", title: "A", task: "t", dependsOn: ["ghost"] }] })),
    /unknown step/u
  );
});

test("AgentOrchestrator: validateDAG detects cycles", () => {
  const orchestrator = new AgentOrchestrator(okRunner());
  assert.equal(orchestrator.validateDAG([{ stepId: "a", dependsOn: [] }, { stepId: "b", dependsOn: ["a"] }]).ok, true);
  const cyclic = orchestrator.validateDAG([
    { stepId: "a", dependsOn: ["c"] },
    { stepId: "b", dependsOn: ["a"] },
    { stepId: "c", dependsOn: ["b"] },
  ]);
  assert.equal(cyclic.ok, false);
  assert.ok(cyclic.cycle.length >= 1);
  assert.throws(() => orchestrator.createWorkflow(workflowDef({ steps: [
    { stepId: "a", agentId: "x", title: "A", task: "t", dependsOn: ["b"] },
    { stepId: "b", agentId: "y", title: "B", task: "u", dependsOn: ["a"] },
  ] })), /cycle/u);
});

test("AgentOrchestrator: sequential DAG execution completes every step in dependency order", async () => {
  const calls: string[] = [];
  const runner: StepRunner = async (step) => {
    calls.push(step.stepId);
    return { ok: true, output: `out:${step.stepId}` };
  };
  const orchestrator = new AgentOrchestrator(runner);
  const workflow = orchestrator.createWorkflow(workflowDef());
  const done = await orchestrator.executeWorkflow(workflow.workflowId);
  assert.equal(done.status, "completed");
  assert.deepEqual(done.steps.map((s) => s.status), ["completed", "completed", "completed"]);
  assert.equal(done.steps[1].output, "out:build");
  assert.equal(calls.indexOf("build"), 1);
  assert.equal(calls.indexOf("verify"), 2);
  assert.ok(done.finishedAt);
  assert.equal(orchestrator.getActiveWorkflows().length, 0);
});

test("AgentOrchestrator: retry -> skip -> fail semantics with a bounded retry budget", async () => {
  let attempts = 0;
  const runner: StepRunner = async () => {
    attempts += 1;
    return { ok: false, error: "boom" };
  };
  const orchestrator = new AgentOrchestrator(runner);
  const workflow = orchestrator.createWorkflow(workflowDef({ steps: [
    { stepId: "a", agentId: "x", title: "A", task: "t", maxRetries: 2 },
    { stepId: "b", agentId: "y", title: "B", task: "u", dependsOn: ["a"] },
  ] }));
  const done = await orchestrator.executeWorkflow(workflow.workflowId);
  assert.equal(done.status, "failed");
  assert.equal(done.error, "boom");
  assert.equal(done.steps[0].status, "failed");
  assert.equal(done.steps[0].retries, 2);
  assert.equal(done.steps[1].status, "skipped", "dependent step skipped after failure");
  assert.equal(attempts, 3, "1 initial + 2 retries");
});

test("AgentOrchestrator: parallel branches both run and blockers fail honestly", async () => {
  const order: string[] = [];
  const runner: StepRunner = async (step) => {
    order.push(step.stepId);
    await new Promise((resolve) => setTimeout(resolve, step.stepId === "slow" ? 30 : 2));
    order.push(`end:${step.stepId}`);
    return { ok: true };
  };
  const orchestrator = new AgentOrchestrator(runner);
  const workflow = orchestrator.createWorkflow(workflowDef({
    steps: [
      { stepId: "slow", agentId: "a", title: "Slow", task: "s" },
      { stepId: "fast", agentId: "b", title: "Fast", task: "f" },
      { stepId: "join", agentId: "c", title: "Join", task: "j", dependsOn: ["slow", "fast"] },
    ],
  }));
  const done = await orchestrator.executeWorkflow(workflow.workflowId);
  assert.equal(done.status, "completed");
  assert.ok(order.includes("end:slow") && order.includes("end:fast"), "both branches ran");
  const joinIndex = order.indexOf("join");
  assert.ok(order.indexOf("end:slow") < joinIndex && order.indexOf("end:fast") < joinIndex, "join waits for both");
});

test("AgentOrchestrator: pause stops between steps and resume continues", async () => {
  const orchestrator = new AgentOrchestrator(okRunner());
  const workflow = orchestrator.createWorkflow(workflowDef({ steps: [
    { stepId: "a", agentId: "x", title: "A", task: "t" },
    { stepId: "b", agentId: "y", title: "B", task: "u", dependsOn: ["a"] },
    { stepId: "c", agentId: "z", title: "C", task: "v", dependsOn: ["b"] },
  ] }));
  const paused = await orchestrator.pauseWorkflow(workflow.workflowId);
  assert.equal(paused.status, "paused");
  const resumed = await orchestrator.resumeWorkflow(workflow.workflowId);
  assert.equal(resumed.status, "completed");
  assert.ok(resumed.steps.every((s) => s.status === "completed"));
});

test("AgentOrchestrator: cancel marks the workflow and remaining steps cancelled", async () => {
  const orchestrator = new AgentOrchestrator(okRunner({ a: "ok" }));
  const workflow = orchestrator.createWorkflow(workflowDef({ steps: [
    { stepId: "a", agentId: "x", title: "A", task: "t" },
    { stepId: "b", agentId: "y", title: "B", task: "u", dependsOn: ["a"] },
    { stepId: "c", agentId: "z", title: "C", task: "v", dependsOn: ["a"] },
  ] }));
  const cancelled = await orchestrator.cancelWorkflow(workflow.workflowId);
  assert.equal(cancelled.status, "cancelled");
  assert.ok(cancelled.steps.every((s) => s.status === "cancelled" || s.status === "pending" || s.status === "skipped"));
});

test("AgentOrchestrator: unknown workflow and double-execution are rejected", async () => {
  const orchestrator = new AgentOrchestrator(okRunner());
  await assert.rejects(() => orchestrator.executeWorkflow("workflow_missing"), /غير موجود/u);
  const workflow = orchestrator.createWorkflow(workflowDef());
  await orchestrator.executeWorkflow(workflow.workflowId);
  await assert.rejects(() => orchestrator.executeWorkflow(workflow.workflowId), /already completed/u);
});

test("AgentOrchestrator: default runner fails clearly (no fake execution)", async () => {
  const orchestrator = new AgentOrchestrator();
  assert.equal(typeof defaultStepRunner, "function");
  const workflow = orchestrator.createWorkflow(workflowDef({ steps: [{ stepId: "a", agentId: "x", title: "A", task: "t" }] }));
  const done = await orchestrator.executeWorkflow(workflow.workflowId);
  assert.equal(done.status, "failed");
  assert.match(done.error ?? "", /no step runner configured/u);
});

test("AgentOrchestrator: emits lifecycle events to the TaskObserver", async () => {
  const observer = new TaskObserver();
  const orchestrator = new AgentOrchestrator(okRunner({ a: "fail" }), observer);
  const workflow = orchestrator.createWorkflow(workflowDef({ steps: [{ stepId: "a", agentId: "x", title: "A", task: "t", maxRetries: 0 }] }));
  await orchestrator.executeWorkflow(workflow.workflowId);
  const events = observer.getEvents(workflow.workflowId);
  const types = events.map((e) => e.type);
  assert.ok(types.includes("started"));
  assert.ok(types.includes("failed"));
});

test("makeCoreStepRunner: executes a step through the real WorkflowExecutor", async () => {
  const system = createPhase1System(tempRoot());
  const runner = makeCoreStepRunner(system.executor);
  const workflow = {
    workflowId: "wf_integration",
    name: "Integration",
    description: "",
    steps: [],
  } as never;
  const step = {
    stepId: "research",
    agentId: "research_agent",
    title: "Research",
    task: "Summarize the benefits of the internet in one sentence.",
    kind: "research",
    dependsOn: [],
    status: "pending",
    retries: 0,
    maxRetries: 0,
    error: null,
    output: null,
  } as never;
  const result = await runner(step, workflow);
  assert.equal(result.ok, true, "mock providers route and complete the step");
  assert.ok(result.ok && typeof result.output === "string");
});

/* ------------------------------------------------------------------ */
/* 3.2.3 — AgentGraph                                                  */
/* ------------------------------------------------------------------ */

test("AgentGraph: addNode/addEdge with fail-closed validation", () => {
  const graph = new AgentGraph();
  graph.addNode({ id: "a", label: "A" });
  graph.addNode({ id: "b", label: "B", status: "working", agentId: "agent_x" });
  graph.addEdge("a", "b");
  assert.equal(graph.size, 2);
  assert.equal(graph.getNode("b")!.status, "working");
  assert.throws(() => graph.addNode({ id: "a" }), /already exists/u);
  assert.throws(() => graph.addNode({ id: "  " }), /non-empty/u);
  assert.throws(() => graph.addEdge("a", "nope"), /unknown node/u);
  assert.throws(() => graph.addEdge("a", "a"), /self-loop/u);
  assert.throws(() => graph.addEdge("a", "b"), /duplicate edge/u);
});

test("AgentGraph: removeNode prunes connected edges", () => {
  const graph = new AgentGraph();
  graph.addNode({ id: "a" });
  graph.addNode({ id: "b" });
  graph.addNode({ id: "c" });
  graph.addEdge("a", "b");
  graph.addEdge("b", "c");
  assert.equal(graph.removeNode("b"), true);
  assert.equal(graph.listEdges().length, 0);
  assert.equal(graph.removeNode("ghost"), false);
});

test("AgentGraph: status updates and defensive copies", () => {
  const graph = new AgentGraph();
  graph.addNode({ id: "a" });
  const node = graph.getNode("a")!;
  node.label = "hacked";
  assert.equal(graph.getNode("a")!.label, "a", "get returns a copy");
  graph.setStatus("a", "error");
  assert.equal(graph.getNode("a")!.status, "error");
  assert.equal(graph.setStatus("a", "bogus" as never), undefined);
});

test("AgentGraph: autoLayout places roots first and dependents on later rows", () => {
  const graph = new AgentGraph();
  for (const id of ["a", "b", "c", "d"]) graph.addNode({ id });
  graph.addEdge("a", "c");
  graph.addEdge("b", "c");
  graph.addEdge("c", "d");
  const layout = graph.autoLayout();
  assert.equal(layout.a.y, 0);
  assert.equal(layout.b.y, 0);
  assert.equal(layout.c.y, GRAPH_LAYOUT.nodeH + GRAPH_LAYOUT.vGap);
  assert.equal(layout.d.y, 2 * (GRAPH_LAYOUT.nodeH + GRAPH_LAYOUT.vGap));
  assert.equal(layout.a.x, 0);
  assert.equal(layout.b.x, GRAPH_LAYOUT.nodeW + GRAPH_LAYOUT.hGap);
});

test("AgentGraph: toJSON/fromJSON round-trips nodes, edges and statuses", () => {
  const graph = new AgentGraph();
  graph.addNode({ id: "a", label: "A", status: "completed", agentId: "x" });
  graph.addNode({ id: "b", label: "B", status: "error" });
  graph.addEdge("a", "b");
  const json = graph.toJSON();
  const restored = new AgentGraph();
  restored.fromJSON(json);
  assert.equal(restored.size, 2);
  assert.equal(restored.getNode("a")!.status, "completed");
  assert.deepEqual(restored.listEdges(), [{ from: "a", to: "b" }]);
  assert.throws(() => restored.fromJSON({ version: 2 }), /invalid graph json/u);
});

test("graphFromSteps: builds a graph with dependency edges", () => {
  const graph = graphFromSteps([
    { stepId: "a", title: "A", agentId: "x" },
    { stepId: "b", title: "B", agentId: "y", dependsOn: ["a"] },
  ], { b: "working" });
  assert.equal(graph.size, 2);
  assert.equal(graph.getNode("b")!.status, "working");
  assert.deepEqual(graph.listEdges(), [{ from: "a", to: "b" }]);
});

/* ------------------------------------------------------------------ */
/* 3.2.4 — TaskObserver                                                */
/* ------------------------------------------------------------------ */

test("TaskObserver: observe records typed events with timestamps and ids", () => {
  const observer = new TaskObserver();
  const event = observer.observe("task_1", "started", "started task_1");
  assert.equal(event.type, "started");
  assert.equal(event.taskId, "task_1");
  assert.match(event.eventId, /^evt_/u);
  assert.match(event.createdAt, /^\d{4}-\d{2}-\d{2}T/u);
  assert.equal(observer.size, 1);
});

test("TaskObserver: invalid types fall back to progress, missing ids to unknown", () => {
  const observer = new TaskObserver();
  assert.equal(observer.observe("task_x", "bogus" as never, "m").type, "progress");
  assert.equal(observer.observe("", "completed", "m").taskId, "unknown");
});

test("TaskObserver: getEvents filters by task and returns defensive copies", () => {
  const observer = new TaskObserver();
  observer.observe("t1", "started", "one");
  observer.observe("t2", "completed", "two");
  const t1 = observer.getEvents("t1");
  assert.equal(t1.length, 1);
  t1[0].message = "hacked";
  assert.equal(observer.getEvents("t1")[0].message, "one");
  assert.equal(observer.getLatestEvent("t1")!.message, "one");
  assert.equal(observer.getLatestEvent("missing"), undefined);
});

test("TaskObserver: subscribe notifies listeners on every event (unsubscribe stops)", () => {
  const observer = new TaskObserver();
  const seen: string[] = [];
  const unsubscribe = observer.subscribe((event) => seen.push(`${event.taskId}:${event.type}`));
  observer.observe("t", "started", "s");
  observer.observe("t", "completed", "c");
  unsubscribe();
  observer.observe("t", "failed", "f");
  assert.deepEqual(seen, ["t:started", "t:completed"]);
});

test("TaskObserver: getStats counts totals, types and per-task", () => {
  const observer = new TaskObserver();
  observer.observe("a", "started", "1");
  observer.observe("a", "completed", "2");
  observer.observe("b", "started", "3");
  observer.observe("b", "retry", "4");
  const stats = observer.getStats();
  assert.equal(stats.totalEvents, 4);
  assert.equal(stats.byType.started, 2);
  assert.equal(stats.byType.completed, 1);
  assert.equal(stats.byType.retry, 1);
  assert.equal(stats.byType.failed, 0);
  assert.equal(stats.byTask.a, 2);
  assert.equal(stats.byTask.b, 2);
  assert.deepEqual(Object.keys(stats.byType).sort(), [...TASK_EVENT_TYPES].sort());
});

test("TaskObserver: rotateEvents enforces the maxEvents bound and clear scopes", () => {
  const observer = new TaskObserver(3);
  for (let i = 0; i < 5; i++) observer.observe("t", "progress", `e${i}`);
  assert.equal(observer.size, 3, "older events rotated out");
  assert.equal(observer.getEvents()[0].message, "e2");
  assert.equal(observer.rotateEvents(), 0, "already within bound");
  assert.equal(observer.clear("other"), 0);
  assert.equal(observer.clear("t"), 3);
  assert.equal(observer.size, 0);
});
