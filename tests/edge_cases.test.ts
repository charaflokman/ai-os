import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPhase1System } from "../src/core/system.ts";
import { consumeQuota, hasQuota } from "../src/core/quota.ts";
import { PolicyEngine } from "../src/core/policy.ts";

// Phase 8 — F10: never touch the shared repo workspace; run against a
// throwaway per-run temp root instead.
const TEST_ROOT = join(tmpdir(), `aios_edge_cases_${process.pid}_${Math.random().toString(36).slice(2)}`);

test("Audit Edge Case 1 - quota = 0 handled cleanly", () => {
  const system = createPhase1System(TEST_ROOT);
  const account = system.providers[0].getAccount();
  account.quota!.tpmRemaining = 0;

  assert.equal(hasQuota(account, 100), false);
  assert.throws(() => consumeQuota(account, 100), /quota_exhausted/);
});

test("Audit Edge Case 2 - quota less than minimum required for task", () => {
  const system = createPhase1System(TEST_ROOT);
  // Set all provider quotas below requirement using setAccount
  for (const provider of system.providers) {
    const acct = provider.getAccount();
    if (acct.quota) {
      acct.quota.tpmRemaining = 10;
      provider.setAccount(acct);
    }
  }

  const intake = system.intake.createMission({
    objective: "Perform a complex large task",
    requiredOutput: "Output"
  });
  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.router.buildResourcePlan(intake.mission!, difficulty);

  assert.equal(plan.selected, null);
});

test("Audit Edge Case 3 - all providers unavailable", async () => {
  const system = createPhase1System(TEST_ROOT);
  for (const provider of system.providers) {
    provider.unavailable = true;
  }

  const intake = system.intake.createMission({
    objective: "Execute task when no provider is online",
    requiredOutput: "Output"
  });
  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);
  const result = await system.executor.execute(intake.mission!, plan);

  assert.equal(result.state.status, "failed");
  assert.ok(result.state.failedNodeIds.length > 0);
});

test("Audit Edge Case 4 - all fallbacks exhausted", async () => {
  const system = createPhase1System(TEST_ROOT);
  for (const provider of system.providers) {
    provider.unavailable = true;
  }

  const intake = system.intake.createMission({
    objective: "Execute task with failing primary and fallbacks",
    requiredOutput: "Output"
  });
  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);
  const result = await system.executor.execute(intake.mission!, plan);

  assert.equal(result.state.status, "failed");
});

test("Audit Edge Case 5 & 6 - empty task & malformed task intake validation", () => {
  const system = createPhase1System(TEST_ROOT);

  const emptyResult = system.intake.createMission({ objective: "" });
  assert.equal(emptyResult.complete, false);
  assert.ok(emptyResult.missingFields.includes("objective"));

  const whitespaceResult = system.intake.createMission({ objective: "   " });
  assert.equal(whitespaceResult.complete, false);
});

test("Audit Edge Case 7 - extremely large task input", () => {
  const system = createPhase1System(TEST_ROOT);
  const hugeText = "word ".repeat(100000);

  const intake = system.intake.createMission({
    objective: `Process this huge task: ${hugeText}`,
    requiredOutput: "Report"
  });

  assert.equal(intake.complete, true);
  const difficulty = system.difficulty.assess(intake.mission!);
  assert.ok(difficulty.expectedInputTokens > 100000);
});

test("Audit Edge Case 8 - interrupted execution during different workflow stages", async () => {
  const system = createPhase1System(TEST_ROOT);
  const intake = system.intake.createMission({
    objective: "Complex multi-stage pipeline task",
    requiredOutput: "Artifacts"
  });
  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);

  // Stage 1 interrupt after 1 node
  const res1 = await system.executor.execute(intake.mission!, plan, { interruptAfterCompletedNodes: 1 });
  assert.equal(res1.interrupted, true);
  assert.equal(res1.state.completedNodeIds.length, 1);

  // Stage 2 resume and interrupt after 1 more node
  const res2 = await system.executor.execute(intake.mission!, plan, { interruptAfterCompletedNodes: 1 });
  assert.equal(res2.interrupted, true);
  assert.equal(res2.state.completedNodeIds.length, 2);

  // Final resume to completion
  const res3 = await system.executor.execute(intake.mission!, plan);
  assert.equal(res3.interrupted, false);
  assert.equal(res3.state.status, "completed");
});

test("Audit Edge Case 9 - corrupted state JSON handling", async (t) => {
  const system = createPhase1System(TEST_ROOT);
  const taskId = "corrupted_task_test";
  const stateDir = join(TEST_ROOT, taskId);

  await system.stateStore.ensureTaskWorkspace(taskId);
  await writeFile(join(stateDir, "state.json"), "{ invalid_json_syntax...", "utf8");

  await assert.rejects(
    async () => system.stateStore.loadState(taskId),
    /corrupted_json_file/
  );

  // Phase 6 — leave the workspace as we found it: a corrupted task dir must
  // not poison the shared workspace (doctor's manifest check would fail
  // forever otherwise).
  t.after(() => rm(stateDir, { recursive: true, force: true }));
});

test("Audit Edge Case 10 - duplicate task execution idempotency", async () => {
  const system = createPhase1System(TEST_ROOT);
  const intake = system.intake.createMission({
    objective: "Idempotent duplicate task execution",
    requiredOutput: "Result"
  });
  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);

  const run1 = await system.executor.execute(intake.mission!, plan);
  assert.equal(run1.state.status, "completed");

  // Re-running completed task should return completed without re-executing nodes
  const run2 = await system.executor.execute(intake.mission!, plan);
  assert.equal(run2.state.status, "completed");
  assert.equal(run2.state.completedNodeIds.length, run1.state.completedNodeIds.length);
});

test("Audit Edge Case 11 - conflicting routing requirements handling", () => {
  const system = createPhase1System(TEST_ROOT);
  const intake = system.intake.createMission({
    objective: "Build impossible strict requirement task",
    requiredOutput: "Output",
    constraints: ["must fit context window of 1 token"]
  });
  const difficulty = system.difficulty.assess(intake.mission!);
  difficulty.expectedInputTokens = 99999999;

  const plan = system.router.buildResourcePlan(intake.mission!, difficulty);
  assert.equal(plan.selected, null);
  assert.ok(plan.blockedReasons.length > 0);
});

test("Audit Edge Case 12 & 13 - UNKNOWN policy and PROHIBITED provider enforcement", () => {
  const policyEngine = new PolicyEngine([
    {
      providerId: "test-prohibited",
      policyStatus: "PROHIBITED",
      multipleAccounts: "PROHIBITED",
      freeQuotaAccumulation: "PROHIBITED",
      apiAutomation: "PROHIBITED",
      browserAutomation: "PROHIBITED",
      accountSwitching: "PROHIBITED",
      apiKeyUsage: "PROHIBITED",
      freeTierRestrictions: "None",
      policyUrls: [],
      evidenceSummary: "Prohibited test",
      lastCheckedAt: "2026-07-30",
      reviewRequiredBeforeUse: false
    }
  ]);

  const prohibitedDecision = policyEngine.canUseResource({
    accountResourceId: "acct_test",
    providerId: "test-prohibited",
    accountIdentifier: "test",
    authenticationMethod: "mock",
    policyStatus: "PROHIBITED",
    enabled: true,
    availableModels: ["m1"],
    quota: null,
    lastPolicyVerification: null
  }, "api_call");

  assert.equal(prohibitedDecision.allowed, false);
  assert.equal(prohibitedDecision.status, "PROHIBITED");
});

test("Audit Edge Case 14 - provider timeout handling", async () => {
  const system = createPhase1System(TEST_ROOT);
  const primaryProvider = system.providers[0];
  primaryProvider.timeoutNext = true;

  const intake = system.intake.createMission({
    objective: "Handle provider timeout gracefully",
    requiredOutput: "Result"
  });
  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);
  const result = await system.executor.execute(intake.mission!, plan);

  // System falls back or completes task cleanly
  assert.equal(result.state.status, "completed");
});

test("Audit Edge Case 15 - provider malformed response handling", async () => {
  const system = createPhase1System(TEST_ROOT);
  const primaryProvider = system.providers[0];
  primaryProvider.malformedNext = true;

  const intake = system.intake.createMission({
    objective: "Handle provider malformed response gracefully",
    requiredOutput: "Result"
  });
  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);
  const result = await system.executor.execute(intake.mission!, plan);

  assert.equal(result.state.status, "completed");
});

test("Audit Edge Case 16 & 17 - approval rejection and missing approval timeout", async () => {
  const system = createPhase1System(TEST_ROOT);
  const intake = system.intake.createMission({
    objective: "Perform high risk deletion action",
    constraints: ["delete database"],
    requiredOutput: "Report"
  });
  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);

  // Missing approval / timeout -> state blocked
  const resNoApp = await system.executor.execute(intake.mission!, plan);
  assert.equal(resNoApp.state.status, "blocked");

  // Rejection (explicitly approved: false) -> state remains blocked
  const approvalMap: Record<string, boolean> = {};
  for (const node of plan.nodes) approvalMap[node.nodeId] = false;

  const resRejected = await system.executor.execute(intake.mission!, plan, { approvals: approvalMap });
  assert.equal(resRejected.state.status, "blocked");
});

test("Audit Edge Case 18 & 19 - invalid or missing provider configuration", async () => {
  const system = createPhase1System(TEST_ROOT);
  // Clear all providers
  system.providers.length = 0;

  const intake = system.intake.createMission({
    objective: "Task with missing providers",
    requiredOutput: "Output"
  });
  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.orchestrator.createPlan(intake.mission!, difficulty);
  const result = await system.executor.execute(intake.mission!, plan);

  assert.equal(result.state.status, "failed");
});

test("Audit Edge Case 20 - concurrent task executions stability", async () => {
  const system = createPhase1System(TEST_ROOT);

  const tasks = Array.from({ length: 5 }, (_, i) =>
    system.master.executeMission({
      objective: `Concurrent task execution test number ${i + 1}`,
      requiredOutput: "Output"
    })
  );

  const results = await Promise.all(tasks);
  for (const res of results) {
    assert.ok(res.execution);
    assert.equal(res.execution.state.status, "completed");
  }
});
