import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rm } from "node:fs/promises";
import { MemoryStore } from "../src/core/memory.ts";
import { LearningLayer } from "../src/core/learning.ts";
import { ModeManager } from "../src/core/jarvisMode.ts";
import { RecommendationEngine } from "../src/core/recommendation.ts";
import { ModelRegistry } from "../src/core/modelRegistry.ts";
import { ProviderRegistry } from "../src/core/providerRegistry.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { PolicyEngine } from "../src/core/policy.ts";
import { createDefaultSkillRegistry, createDefaultToolRegistry } from "../src/core/skill.ts";
import { MockProvider } from "../src/providers/mockProvider.ts";
import { createMockPolicies, createMockProviders } from "../src/providers/mockCatalog.ts";

test("MemoryStore — handles CRUD, searches, dynamic importance, and secret gating", async () => {
  const tmpFile = join(tmpdir(), `jarvis_memory_${Date.now()}.json`);
  const store = new MemoryStore(tmpFile);

  try {
    // 1. Load on empty file
    await store.load();
    assert.equal(store.listAll().length, 0);

    // 2. Create valid entry
    const entry = await store.createEntry({
      type: "USER_PREFERENCE",
      content: "Prefers to write code in TypeScript.",
      source: "USER",
      confidence: "CONFIRMED",
      scope: "USER",
      tags: ["TypeScript", "Coding"],
    });

    assert.ok(entry.id.startsWith("mem_"));
    assert.equal(entry.content, "Prefers to write code in TypeScript.");
    assert.equal(entry.importance, 10); // explicit user (5 + 2) + confirmed (2) + USER_PREFERENCE (1) = 10
    assert.deepEqual(entry.tags, ["typescript", "coding"]); // lowercase

    // 3. Update entry
    const updated = await store.updateEntry(entry.id, {
      content: "Prefers to write clean code in TypeScript and Node.js.",
      importance: 9,
    });
    assert.ok(updated);
    assert.equal(updated.content, "Prefers to write clean code in TypeScript and Node.js.");
    assert.equal(updated.importance, 9);

    // 4. Secret / Credential block checks
    await assert.rejects(async () => {
      await store.createEntry({
        type: "IMPORTANT_FACT",
        content: "My OpenAI secret key is sk-1234567890abcdef1234567890abcdef",
        source: "USER",
        confidence: "HIGH",
        scope: "USER",
        tags: [],
      });
    }, /Security block/);

    await assert.rejects(async () => {
      await store.createEntry({
        type: "IMPORTANT_FACT",
        content: "The database password=supersecretpass123",
        source: "USER",
        confidence: "HIGH",
        scope: "USER",
        tags: [],
      });
    }, /Security block/);

    // 5. Querying relevance
    const relevant = store.getRelevantMemories({ scope: "USER", tags: ["typescript"] });
    assert.equal(relevant.length, 1);
    assert.equal(relevant[0].id, entry.id);

    // 6. Keyword Search
    const searchResult = store.searchMemories("clean");
    assert.equal(searchResult.length, 1);
    assert.equal(searchResult[0].id, entry.id);

    // 7. Persistence validation
    const secondStore = new MemoryStore(tmpFile);
    await secondStore.load();
    assert.equal(secondStore.listAll().length, 1);
    assert.equal(secondStore.listAll()[0].id, entry.id);

    // 8. Delete entry
    const deleted = await store.deleteEntry(entry.id);
    assert.ok(deleted);
    assert.equal(store.listAll().length, 0);

  } finally {
    await rm(tmpFile, { force: true }).catch(() => undefined);
  }
});

test("LearningLayer — records feedback signals, performance signals, and routing preferences", async () => {
  const tmpFile = join(tmpdir(), `jarvis_learning_${Date.now()}.json`);
  const learning = new LearningLayer(tmpFile);

  try {
    await learning.load();

    // 1. Record recommendation feedback with correction check
    const feedback = await learning.recordFeedback({
      recommendationId: "rec_1",
      action: "accepted",
      entityId: "tool_search",
      entityKind: "tool",
    });
    assert.equal(feedback.recommendationId, "rec_1");
    assert.equal(feedback.action, "accepted");
    assert.ok(feedback.timestamp);

    // Rejection of credentials inside corrections
    await assert.rejects(async () => {
      await learning.recordFeedback({
        recommendationId: "rec_2",
        action: "modified",
        entityId: "tool_search",
        entityKind: "tool",
        correctionText: "My key is sk-1234567890abcdef",
      });
    }, /Security block/);

    // 2. Performance metrics calculations
    await learning.recordPerformanceSignal({
      entityId: "tool.inspect",
      entityKind: "tool",
      success: true,
    });
    await learning.recordPerformanceSignal({
      entityId: "tool.inspect",
      entityKind: "tool",
      success: false,
    });

    const metrics = learning.getPerformanceMetrics("tool.inspect");
    assert.equal(metrics.successCount, 1);
    assert.equal(metrics.failureCount, 1);
    assert.equal(metrics.successRate, 0.5);

    // 3. Routing preferences tracking and ranking
    await learning.recordRoutingPreference({
      taskType: "coding",
      preferredModelId: "mock-model-a",
      preferredProviderId: "mock-prov",
      success: true,
    });
    await learning.recordRoutingPreference({
      taskType: "coding",
      preferredModelId: "mock-model-b",
      preferredProviderId: "mock-prov",
      success: false,
    });
    await learning.recordRoutingPreference({
      taskType: "coding",
      preferredModelId: "mock-model-a",
      preferredProviderId: "mock-prov",
      success: true,
    });

    const ranking = learning.getPreferredModelsForTaskType("coding");
    assert.equal(ranking.length, 2);
    assert.equal(ranking[0].modelId, "mock-model-a");
    assert.equal(ranking[0].successRate, 1.0); // 2 successes out of 2 = 100%
    assert.equal(ranking[1].modelId, "mock-model-b");
    assert.equal(ranking[1].successRate, 0.0); // 0 successes = 0%

  } finally {
    await rm(tmpFile, { force: true }).catch(() => undefined);
  }
});

test("ModeManager — manages Jarvis mode transitions and registrations with validation", () => {
  const manager = new ModeManager();

  // 1. Initial State
  const initial = manager.getActiveMode();
  assert.equal(initial.id, "GENERAL");
  assert.ok(manager.getActivePermissions().includes("workspace.read"));

  // 2. Switching Modes
  manager.switchMode("DEVELOPMENT");
  const current = manager.getActiveMode();
  assert.equal(current.id, "DEVELOPMENT");
  assert.ok(manager.isAgentPreferred("implementation_agent"));
  assert.ok(manager.isToolPreferred("text.transform"));

  // Switching to unknown fails
  assert.throws(() => {
    manager.switchMode("FANTASY_MODE");
  }, /Cannot switch to unknown/);

  // 3. Registering custom mode
  manager.registerMode({
    id: "CUSTOM_AUTOMATION",
    name: "Custom Automation",
    description: "Sandbox for executing workflow scripts.",
    preferredAgents: ["results_reporter"],
    preferredSkills: [],
    preferredTools: [],
    preferredWorkflows: [],
    permissions: ["workspace.read", "workspace.write"],
  });

  // Re-registering duplicate fails
  assert.throws(() => {
    manager.registerMode({
      id: "CUSTOM_AUTOMATION",
      name: "Custom Automation",
      description: "Sandbox",
      preferredAgents: [],
      preferredSkills: [],
      preferredTools: [],
      preferredWorkflows: [],
      permissions: [],
    });
  }, /is already registered/);

  // Gating unauthorized permissions
  assert.throws(() => {
    manager.registerMode({
      id: "DANGEROUS_MODE",
      name: "Dangerous Mode",
      description: "Attempts root access",
      preferredAgents: [],
      preferredSkills: [],
      preferredTools: [],
      preferredWorkflows: [],
      permissions: ["root.execution"], // Not allowed!
    });
  }, /Unauthorized permission/);
});

test("RecommendationEngine — filters results by mode context, policies, quotas, and privacy gates", async () => {
  const providers = createMockProviders();
  const providerRegistry = new ProviderRegistry();
  for (const prov of providers) {
    providerRegistry.register(prov);
  }

  const modelRegistry = new ModelRegistry(providerRegistry);
  const accountRegistry = new AccountRegistry();
  for (const prov of providers) {
    accountRegistry.register(prov.getAccount(), undefined);
  }

  const policyEngine = new PolicyEngine(createMockPolicies());
  const toolRegistry = createDefaultToolRegistry();
  const skillRegistry = createDefaultSkillRegistry();
  const modeManager = new ModeManager();

  const engine = new RecommendationEngine({
    modelRegistry,
    providerRegistry,
    accountRegistry,
    policyEngine,
    toolRegistry,
    skillRegistry,
    modeManager,
  });

  // 1. Standard context in GENERAL Mode
  const standardRecs = engine.recommend({
    taskType: "simple",
    requiredCapabilities: ["web_search"],
  });

  // We expect WebSearchTool to be recommended for web_search capability
  const toolRec = standardRecs.find((r) => r.entityKind === "tool" && r.entityId === "web.search");
  assert.ok(toolRec);
  assert.ok(toolRec.explanations.some((exp) => exp.includes("web_search")));

  // 2. PRIVACY Gating — LOCAL_ONLY constraint
  const localRecs = engine.recommend({
    taskType: "simple",
    requiredCapabilities: [],
    privacyLevel: "LOCAL_ONLY",
  });

  // In LOCAL_ONLY mode, only mock-local model should be present; mock-openai/anthropic must be blocked
  const allowedModels = localRecs.filter((r) => r.entityKind === "model");
  assert.ok(allowedModels.every((r) => r.entityId === "mock-local-small"));
  assert.equal(allowedModels.length, 1);

  // 3. Quota restriction
  const exhaustedAccount = accountRegistry.get("acct_mock_openai");
  if (exhaustedAccount && exhaustedAccount.quota) {
    const exhaustedQuota = {
      ...exhaustedAccount.quota,
      tpmRemaining: 0,
      rpmRemaining: 0,
    };
    accountRegistry.updateQuota("acct_mock_openai", exhaustedQuota);
  }

  const quotaRecs = engine.recommend({
    taskType: "coding",
    estimatedTokens: 1000,
  });

  // Since mock-openai's quota is exhausted, gpt models should not be in recommendations
  const recommendedModels = quotaRecs.filter((r) => r.entityKind === "model");
  assert.ok(recommendedModels.every((r) => !r.entityId.includes("openai")));
});
