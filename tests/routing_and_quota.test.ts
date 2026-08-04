import { test } from "node:test";
import assert from "node:assert/strict";
import { createPhase1System } from "../src/core/system.ts";
import { resetQuotaIfNeeded, hasQuota, consumeQuota, allocateAcrossRoutes } from "../src/core/quota.ts";

test("Quota Calculations & Reset - handles quota tracking correctly", () => {
  const system = createPhase1System();
  const account = system.providers[0].getAccount();

  assert.ok(account.quota);
  assert.equal(hasQuota(account, 500), true);
  assert.equal(hasQuota(account, 9999999), false);

  const updatedAccount = consumeQuota(account, 100);
  assert.equal(updatedAccount.quota!.tpmRemaining, account.quota.tpmRemaining - 100);
});

test("Scenario A - Simple task routes to cheap appropriate resource", () => {
  const system = createPhase1System();
  const intake = system.intake.createMission({
    objective: "Summarize this input document into a short clean summary",
    requiredOutput: "Text summary"
  });

  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.router.buildResourcePlan(intake.mission!, difficulty);

  assert.ok(plan.selected);
  assert.equal(plan.selected.modelId, "mock-openai-cheap");
});

test("Scenario B - Complex coding task routes to stronger appropriate resource", () => {
  const system = createPhase1System();
  const intake = system.intake.createMission({
    objective: "Build a complex architecture multi-agent production coding system",
    requiredOutput: "Source code"
  });

  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.router.buildResourcePlan(intake.mission!, difficulty);

  assert.ok(plan.selected);
  assert.ok(["mock-openai-strong", "mock-anthropic-strong"].includes(plan.selected.modelId));
});

test("Scenario C - Preferred resource lacks quota, triggering fallback", () => {
  const system = createPhase1System();
  
  // Exhaust primary mock-openai-cheap quota
  const openaiProvider = system.providers.find((p) => p.providerId === "mock-openai")!;
  const currentAccount = openaiProvider.getAccount();
  // Consume almost all TPM
  openaiProvider.complete({
    taskId: "t1",
    nodeId: "n1",
    modelId: "mock-openai-cheap",
    inputTokens: currentAccount.quota!.tpmRemaining - 10,
    outputTokens: 0
  });

  const intake = system.intake.createMission({
    objective: "Simple text task",
    requiredOutput: "Summary"
  });
  const difficulty = system.difficulty.assess(intake.mission!);

  const plan = system.router.buildResourcePlan(intake.mission!, difficulty);
  assert.ok(plan.selected);
  assert.notEqual(plan.selected.modelId, "mock-openai-cheap");
});

test("Scenario D - Split allocation across permitted resources when required", () => {
  const system = createPhase1System();
  const accounts = system.providers.map((p) => p.getAccount());

  const mockRoutes = [
    {
      providerId: "mock-openai",
      accountResourceId: "acct_mock_openai",
      modelId: "mock-openai-cheap",
      reason: "test",
      estimatedInputTokens: 5000,
      estimatedOutputTokens: 5000,
      estimatedLatencyMs: 100,
      estimatedCostUsd: 0.01,
      fallbackModelIds: [],
      providerKind: "openai" as const
    },
    {
      providerId: "mock-anthropic",
      accountResourceId: "acct_mock_anthropic",
      modelId: "mock-anthropic-strong",
      reason: "test",
      estimatedInputTokens: 5000,
      estimatedOutputTokens: 5000,
      estimatedLatencyMs: 100,
      estimatedCostUsd: 0.01,
      fallbackModelIds: [],
      providerKind: "anthropic" as const
    }
  ];

  const allocation = allocateAcrossRoutes(mockRoutes, accounts, 15000);
  assert.ok(allocation.length >= 2);
  const totalAllocated = allocation.reduce((sum, item) => sum + item.allocatedTokens, 0);
  assert.equal(totalAllocated, 15000);
});

test("Scenario H - PROHIBITED resource is NEVER selected", () => {
  const system = createPhase1System();

  const prohibitedDecision = system.policyEngine.canUseResource({
    accountResourceId: "acct_mock_prohibited",
    providerId: "mock-prohibited",
    accountIdentifier: "prohibited",
    authenticationMethod: "mock",
    policyStatus: "PROHIBITED",
    enabled: true,
    availableModels: ["mock-prohibited-model"],
    quota: null,
    lastPolicyVerification: null
  }, "api_call");

  assert.equal(prohibitedDecision.allowed, false);
  assert.equal(prohibitedDecision.status, "PROHIBITED");

  const intake = system.intake.createMission({
    objective: "Run task with prohibited resources nearby",
    requiredOutput: "Output"
  });
  const difficulty = system.difficulty.assess(intake.mission!);
  const plan = system.router.buildResourcePlan(intake.mission!, difficulty);

  for (const candidate of plan.legalCandidates) {
    assert.notEqual(candidate.providerId, "mock-prohibited");
    assert.notEqual(candidate.modelId, "mock-prohibited-model");
  }
});

test("Scenario I - UNKNOWN policy triggers human approval requirement", () => {
  const system = createPhase1System();
  const unknownDecision = system.policyEngine.canUseResource({
    accountResourceId: "acct_mock_gemini",
    providerId: "mock-gemini",
    accountIdentifier: "unknown-policy-acct",
    authenticationMethod: "mock",
    policyStatus: "UNKNOWN",
    enabled: true,
    availableModels: ["mock-gemini-balanced"],
    quota: null,
    lastPolicyVerification: null
  }, "api_call");

  assert.equal(unknownDecision.allowed, false);
  assert.equal(unknownDecision.requiresHumanApproval, true);
  assert.equal(unknownDecision.status, "UNKNOWN");
});
