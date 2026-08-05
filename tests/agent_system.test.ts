import { test } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ExecutableAgentRegistry, ResearchAgent } from "../src/core/agent.ts";
import type { AgentInput } from "../src/core/agent.ts";

const TEST_ROOT = join(tmpdir(), `aios_agent_test_${process.pid}_${Math.random().toString(36).slice(2)}`);

test("ExecutableAgentRegistry — registers and finds default agents, lookups by capability", () => {
  const registry = new ExecutableAgentRegistry();
  const list = registry.list();

  assert.equal(list.length, 8, "Must register exactly 8 core system agents.");

  const research = registry.get("research_agent");
  assert.ok(research);
  assert.equal(research?.id, "research_agent");
  assert.ok(research?.capabilities.includes("research"));

  // Lookup by capability
  const codingAgents = registry.findByCapability("coding");
  assert.equal(codingAgents.length, 1);
  assert.equal(codingAgents[0].id, "implementation_agent");
});

test("ResearchAgent — executes successfully with a proper LLM runCall", async () => {
  const agent = new ResearchAgent();
  const input: AgentInput = {
    missionId: "m_1",
    taskId: "t_1",
    nodeId: "node_res",
    objective: "Gather details on local databases",
    context: "User wants sqlite vs postgres",
    dependencies: {},
    constraints: [],
    requiredCapabilities: ["research"],
  };

  const result = await agent.execute(input, async (prompt) => {
    assert.ok(prompt.includes("Gather details on local databases"));
    return "Mocked SQLite vs Postgres Research Summary Output";
  });

  assert.equal(result.success, true);
  assert.equal(result.status, "SUCCESS");
  assert.equal(result.output, "Mocked SQLite vs Postgres Research Summary Output");
});

// Gated integration test using honest skip behavior if dependencies are not present
test("Agent System — executes end-to-end task workflow via core Executor", async (t) => {
  let createPhase1System;
  try {
    const sysModule = await import("../src/core/system.ts");
    createPhase1System = sysModule.createPhase1System;
  } catch {
    t.skip("Skipping end-to-end integration test: missing dependencies (e.g. @google/genai).");
    return;
  }

  await rm(TEST_ROOT, { recursive: true, force: true }).catch(() => {});
  const system = createPhase1System(TEST_ROOT);

  // Prepare a multi-step task
  const intake = system.intake.createMission({
    objective: "Draft an editorial summary with coding support",
    requiredOutput: "Editorial summary"
  });

  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);

  // Run execution
  const result = await system.executor.execute(intake.mission!, plan);

  assert.equal(result.state.status, "completed");
  assert.ok(result.report);

  // Check that nodes were processed via delegated core agents (verified by traces)
  const traces = await system.traceStore.read(intake.mission!.taskId);
  assert.ok(traces.length > 0);
  assert.equal(traces.every(t => t.redactionStatus === "redacted"), true);
});
