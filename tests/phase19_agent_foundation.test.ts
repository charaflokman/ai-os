import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentRegistry, createDefaultAgentRegistry, agentPlanView } from "../src/core/agentRegistry.ts";
import type { AgentDefinition } from "../src/core/agentRegistry.ts";
import { WorkflowOrchestrator } from "../src/core/planner.ts";
import { TaskDifficultyAgent } from "../src/core/difficulty.ts";
import { DailyMissionIntakeAgent } from "../src/core/intake.ts";
import { createPhase1System } from "../src/core/system.ts";
import type { IntakeAnswers } from "../src/core/intake.ts";
import type { MissionBrief } from "../src/core/types.ts";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WORKSPACE_META_DIR = ".ai-os";

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "aios-phase19-"));
  mkdirSync(join(dir, WORKSPACE_META_DIR), { recursive: true });
  return dir;
}

/** Complete intake answers that never trigger clarifying questions. */
function completeBrief(intake: DailyMissionIntakeAgent, objective: string, requiredOutput: string): MissionBrief {
  const answers: IntakeAnswers = { objective, requiredOutput, context: "context" };
  const result = intake.createMission(answers);
  if (!result.complete || !result.mission) {
    throw new Error(`intake did not complete for "${objective}" (questions: ${result.questions.join("; ")})`);
  }
  return result.mission;
}

test("AgentRegistry: registers agents, rejects duplicates and bad ids (fail-closed)", () => {
  const registry = new AgentRegistry();
  registry.register({
    id: "evaluator",
    role: "Evaluator",
    kind: "hybrid",
    capabilities: ["evaluation"],
    requiredModelCapabilities: ["reasoning"],
    toolAllowlist: [],
    permissions: [],
    defaultModelHint: "",
  });
  assert.equal(registry.size, 1);
  assert.throws(() =>
    registry.register({
      id: "evaluator",
      role: "Evaluator again",
      kind: "hybrid",
      capabilities: [],
      requiredModelCapabilities: [],
      toolAllowlist: [],
      permissions: [],
      defaultModelHint: "",
    })
  );
  assert.throws(() => registry.register({ id: "" } as unknown as AgentDefinition));
  assert.throws(() => registry.register(undefined as unknown as AgentDefinition));
});

test("AgentRegistry: registerMany is atomic (no partial write on invalid input)", () => {
  const registry = new AgentRegistry();
  const valid: AgentDefinition = {
    id: "alpha",
    role: "Alpha",
    kind: "llm",
    capabilities: ["a"],
    requiredModelCapabilities: [],
    toolAllowlist: [],
    permissions: [],
    defaultModelHint: "",
  };
  assert.throws(() =>
    registry.registerMany([valid, { id: "" } as unknown as AgentDefinition])
  );
  assert.equal(registry.size, 0, "no partial registration");
  registry.registerMany([valid, { ...valid, id: "beta" }]);
  assert.equal(registry.size, 2);
});

test("AgentRegistry: returns defensive copies so callers cannot mutate the registry", () => {
  const registry = new AgentRegistry();
  const source: AgentDefinition = {
    id: "alpha",
    role: "Alpha",
    kind: "llm",
    capabilities: ["a", "b"],
    requiredModelCapabilities: ["reasoning"],
    toolAllowlist: ["math.evaluate"],
    permissions: ["p"],
    defaultModelHint: "model-x",
  };
  registry.register(source);
  const first = registry.get("alpha")!;
  first.capabilities.push("hacked");
  first.permissions.push("hacked");
  const second = registry.get("alpha")!;
  assert.deepEqual(second.capabilities, ["a", "b"], "array copy isolated");
  assert.deepEqual(second.permissions, ["p"], "array copy isolated");
  const listed = registry.list();
  listed[0].toolAllowlist.push("hacked");
  assert.deepEqual(registry.get("alpha")!.toolAllowlist, ["math.evaluate"], "list returns copies");
});

test("AgentRegistry: lookup and capability search work", () => {
  const registry = createDefaultAgentRegistry();
  assert.equal(registry.has("evaluator"), true);
  assert.equal(registry.has("nope"), false);
  assert.equal(registry.resolve("evaluator").role, "Evaluator");
  assert.equal(registry.resolve("ghost").role, "ghost", "unknown id resolves to safe fallback");
  const researchers = registry.findByCapability("research");
  assert.ok(researchers.some((agent) => agent.id === "research_agent"));
});

test("createDefaultAgentRegistry: exactly the real planner agents, no phantom inventory", () => {
  const registry = createDefaultAgentRegistry();
  const expectedIds = [
    "task_workflow_orchestrator",
    "research_agent",
    "implementation_agent",
    "verification_service",
    "natural_writing_editorial_agent",
    "approval_agent",
    "evaluator",
    "results_reporter",
  ];
  const ids = registry.list().map((agent) => agent.id).sort();
  assert.deepEqual(ids, [...expectedIds].sort());
  for (const agent of registry.list()) {
    assert.ok(["llm", "deterministic_service", "hybrid", "human_gate"].includes(agent.kind), `${agent.id} has a valid kind`);
  }
});

test("agentPlanView: deterministic node -> agent edges for a real plan", () => {
  const registry = createDefaultAgentRegistry();
  const intake = new DailyMissionIntakeAgent();
  const brief = completeBrief(intake, "Write an email to the client", "Email draft");
  const difficulty = new TaskDifficultyAgent().assess(brief);
  const plan = new WorkflowOrchestrator().createPlan(brief, difficulty);
  const view = agentPlanView(plan, registry);

  assert.ok(view.length >= 3, "a writing task plans at least plan + editorial + evaluation + report");
  const byId = new Map(view.map((entry) => [entry.nodeId, entry]));
  const editorial = byId.get("editorial");
  assert.ok(editorial, "editorial node present for writing objective");
  assert.equal(editorial.agentId, "natural_writing_editorial_agent");
  assert.equal(editorial.agentKind, "llm");
  const report = byId.get("report");
  assert.equal(report.agentId, "results_reporter");

  for (const entry of view) {
    assert.ok(registry.has(entry.agentId), `node ${entry.nodeId} resolves to a registered agent`);
    assert.ok(Array.isArray(entry.dependsOn));
  }
});

test("agentPlanView: every assignedTo value in every plan shape resolves in the registry", () => {
  const registry = createDefaultAgentRegistry();
  const intake = new DailyMissionIntakeAgent();
  const difficulty = new TaskDifficultyAgent();
  const orchestrator = new WorkflowOrchestrator();

  const objectives: Array<[string, string]> = [
    ["Build a small CLI tool and test it", "CLI tool"],
    ["Summarize this article for a report", "Report"],
    ["Research the topic and write a paper", "Paper"],
    ["Delete the old branch", "Confirmation"],
    ["Just tell me the answer", "Answer"],
  ];
  for (const [objective, requiredOutput] of objectives) {
    const brief = completeBrief(intake, objective, requiredOutput);
    const profile = difficulty.assess(brief);
    const plan = orchestrator.createPlan(brief, profile);
    for (const node of plan.nodes) {
      assert.ok(registry.has(node.assignedTo), `objective "${objective}" node "${node.nodeId}" uses registered agent "${node.assignedTo}"`);
    }
  }
});

test("system: createPhase1System exposes the agent registry and agentPlanView (additive)", () => {
  const system = createPhase1System(tempRoot());
  assert.ok(system.agents instanceof AgentRegistry);
  assert.equal(typeof system.agentPlanView, "function");
  assert.equal(system.agents.size, 8);

  const intake = new DailyMissionIntakeAgent();
  const brief = completeBrief(intake, "Write a report", "Report");
  const difficulty = new TaskDifficultyAgent().assess(brief);
  const plan = new WorkflowOrchestrator().createPlan(brief, difficulty);
  const view = system.agentPlanView(plan, system.agents);
  assert.ok(view.length > 0);
  assert.ok(view.every((entry: { agentRole: string }) => typeof entry.agentRole === "string"));
});

test("agentPlanView: defensive on malformed plan input", () => {
  const registry = createDefaultAgentRegistry();
  assert.deepEqual(agentPlanView(null as unknown as { nodes: unknown[] }, registry), []);
  assert.deepEqual(agentPlanView({ nodes: null } as unknown as { nodes: unknown[] }, registry), []);
});
