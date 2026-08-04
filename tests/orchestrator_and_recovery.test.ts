import { test } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPhase1System } from "../src/core/system.ts";

// Phase 8 — F10: never touch the shared repo workspace; run against a
// throwaway per-run temp root instead.
const TEST_ROOT = join(tmpdir(), `aios_orchestrator_${process.pid}_${Math.random().toString(36).slice(2)}`);

test("Workflow Execution & Trace Recording - runs workflow and writes redacted traces", async () => {
  const testRoot = join(TEST_ROOT, "test_run_1");
  await rm(testRoot, { recursive: true, force: true }).catch(() => {});

  const system = createPhase1System(TEST_ROOT);
  const intake = system.intake.createMission({
    objective: "Write a small research summary",
    requiredOutput: "Summary document"
  });

  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);
  const result = await system.executor.execute(intake.mission!, plan);

  assert.equal(result.state.status, "completed");
  assert.ok(result.report);

  const traces = await system.traceStore.read(intake.mission!.taskId);
  assert.ok(traces.length > 0);
  assert.equal(traces[0].redactionStatus, "redacted");
});

test("Scenario F - Interrupted task state recovery and resume", async () => {
  const system = createPhase1System(TEST_ROOT);
  const intake = system.intake.createMission({
    objective: "Build a coding module with tests",
    requiredOutput: "Code files"
  });

  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);

  // Execute partially (interrupt after 1 step)
  const partialResult = await system.executor.execute(intake.mission!, plan, { interruptAfterCompletedNodes: 1 });
  assert.equal(partialResult.interrupted, true);
  assert.equal(partialResult.state.status, "interrupted");
  assert.equal(partialResult.state.completedNodeIds.length, 1);

  // Resume execution from saved checkpoint
  const resumedResult = await system.executor.execute(intake.mission!, plan);
  assert.equal(resumedResult.interrupted, false);
  assert.equal(resumedResult.state.status, "completed");
  assert.equal(resumedResult.state.completedNodeIds.length, plan.nodes.length);
});

test("Scenario E - Provider failure recovers using fallback route", async () => {
  const system = createPhase1System(TEST_ROOT);

  // Mark mock-openai to fail on next call
  const openaiProvider = system.providers.find((p) => p.providerId === "mock-openai")!;
  openaiProvider.failNext = true;

  const intake = system.intake.createMission({
    objective: "Perform coding task",
    requiredOutput: "Tested code"
  });

  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);
  const result = await system.executor.execute(intake.mission!, plan);

  assert.equal(result.state.status, "completed");
  assert.ok(result.state.routeHistory.length > 0);
});

test("Scenario G - High-impact action requires human approval", async () => {
  const system = createPhase1System(TEST_ROOT);
  const intake = system.intake.createMission({
    objective: "Delete production database and deploy new code",
    constraints: ["delete production"],
    requiredOutput: "Action report"
  });

  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);

  // Without approval -> gets blocked
  const blockedResult = await system.executor.execute(intake.mission!, plan);
  assert.equal(blockedResult.state.status, "blocked");
  assert.ok(blockedResult.state.approvals.length > 0);

  // With approval -> succeeds
  const approvalMap: Record<string, boolean> = {};
  for (const node of plan.nodes) {
    approvalMap[node.nodeId] = true;
  }

  const approvedResult = await system.executor.execute(intake.mission!, plan, { approvals: approvalMap });
  assert.equal(approvedResult.state.status, "completed");
});
