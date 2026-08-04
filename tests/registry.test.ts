import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ProviderRegistry } from "../src/core/providerRegistry.ts";
import { ModelRegistry, difficultyToCapabilityRequirements, matchCapabilities } from "../src/core/modelRegistry.ts";
import { ModelRouter } from "../src/core/router.ts";
import { PolicyEngine } from "../src/core/policy.ts";
import type { AccountResource, ModelCatalogEntry } from "../src/core/types.ts";
import { MockProvider } from "../src/providers/mockProvider.ts";
import { defaultCapabilities } from "../src/providers/types.ts";
import { createPhase1System } from "../src/core/system.ts";

// ===========================================================================
// ProviderRegistry
// ===========================================================================

describe("ProviderRegistry", () => {
  it("register a provider and list it", () => {
    const registry = new ProviderRegistry();
    const provider = new MockProvider("test-provider", "openai", {
      accountResourceId: "acct_test",
      providerId: "test-provider",
      accountIdentifier: "test",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: ["test-model"],
      quota: null,
      lastPolicyVerification: null,
    }, [{
      modelId: "test-model",
      providerId: "test-provider",
      providerKind: "openai",
      displayName: "Test",
      taskTypes: [],
      contextWindowTokens: 4096,
      supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false },
      inputCostPerMillion: 0,
      outputCostPerMillion: 0,
      latencyMs: 100,
      qualityScore: 0.5,
      reliabilityScore: 0.5,
      policyStatus: "ALLOWED",
      available: true,
    }]);

    registry.register(provider);
    assert.equal(registry.size, 1);
    assert.ok(registry.has("test-provider"));
    assert.equal(registry.get("test-provider"), provider);
    assert.equal(registry.list().length, 1);
  });

  it("prevent duplicate registration", () => {
    const registry = new ProviderRegistry();
    const provider = new MockProvider("dup", "openai", {
      accountResourceId: "acct",
      providerId: "dup",
      accountIdentifier: "test",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    }, []);

    registry.register(provider);
    assert.throws(() => registry.register(provider), /مسجل مسبقًا/);
  });

  it("unregister a provider", () => {
    const registry = new ProviderRegistry();
    const provider = new MockProvider("to-remove", "openai", {
      accountResourceId: "acct",
      providerId: "to-remove",
      accountIdentifier: "test",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    }, []);

    registry.register(provider);
    assert.equal(registry.size, 1);
    assert.ok(registry.unregister("to-remove"));
    assert.equal(registry.size, 0);
    assert.equal(registry.unregister("nonexistent"), false);
  });

  it("return undefined for unknown provider", () => {
    const registry = new ProviderRegistry();
    assert.equal(registry.get("nonexistent"), undefined);
    assert.equal(registry.has("nonexistent"), false);
  });
});

// ===========================================================================
// ModelRegistry
// ===========================================================================

describe("ModelRegistry", () => {
  it("aggregate models from registered providers with capabilities", () => {
    const registry = new ProviderRegistry();
    const provider = new MockProvider("test-provider", "openai", {
      accountResourceId: "acct_test",
      providerId: "test-provider",
      accountIdentifier: "test",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: ["coding-model"],
      quota: null,
      lastPolicyVerification: null,
    }, [{
      modelId: "coding-model",
      providerId: "test-provider",
      providerKind: "openai",
      displayName: "Coding Model",
      taskTypes: ["coding"],
      contextWindowTokens: 64000,
      supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true },
      inputCostPerMillion: 1.0,
      outputCostPerMillion: 3.0,
      latencyMs: 200,
      qualityScore: 0.9,
      reliabilityScore: 0.95,
      policyStatus: "ALLOWED",
      available: true,
    }]);

    registry.register(provider);
    const modelReg = new ModelRegistry(registry);
    const all = modelReg.getAll();

    assert.equal(all.length, 1);
    assert.equal(all[0].modelId, "coding-model");
    assert.equal(all[0].providerId, "test-provider");
    assert.equal(all[0].contextWindow, 64000);
    assert.equal(all[0].inputCost, 1.0);
    assert.equal(all[0].outputCost, 3.0);
    assert.equal(all[0].available, true);
    assert.ok(all[0].capabilities.coding);
    assert.ok(all[0].capabilities.tool_calling);
    assert.ok(all[0].capabilities.long_context);
    assert.ok(all[0].capabilities.high_quality);
  });

  it("findById returns correct model", () => {
    const registry = new ProviderRegistry();
    const provider = new MockProvider("p1", "openai", {
      accountResourceId: "acct",
      providerId: "p1",
      accountIdentifier: "test",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: ["model-a", "model-b"],
      quota: null,
      lastPolicyVerification: null,
    }, [
      { modelId: "model-a", providerId: "p1", providerKind: "openai", displayName: "A", taskTypes: [], contextWindowTokens: 8000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.5, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: true },
      { modelId: "model-b", providerId: "p1", providerKind: "openai", displayName: "B", taskTypes: [], contextWindowTokens: 16000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.5, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: true },
    ]);

    registry.register(provider);
    const modelReg = new ModelRegistry(registry);
    const found = modelReg.findById("model-b");
    assert.ok(found);
    assert.equal(found.modelId, "model-b");
    assert.equal(found.contextWindow, 16000);
    assert.equal(modelReg.findById("nonexistent"), undefined);
  });

  it("findByCapability filters correctly", () => {
    const registry = new ProviderRegistry();
    const provider = new MockProvider("p1", "openai", {
      accountResourceId: "acct",
      providerId: "p1",
      accountIdentifier: "test",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: ["model-a", "model-b"],
      quota: null,
      lastPolicyVerification: null,
    }, [
      { modelId: "model-a", providerId: "p1", providerKind: "openai", displayName: "A", taskTypes: ["coding"], contextWindowTokens: 8000, supports: { tools: true, structuredOutput: false, vision: false, citations: false, code: true }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.9, reliabilityScore: 0.9, policyStatus: "ALLOWED", available: true },
      { modelId: "model-b", providerId: "p1", providerKind: "openai", displayName: "B", taskTypes: [], contextWindowTokens: 8000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.4, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: true },
    ]);

    registry.register(provider);
    const modelReg = new ModelRegistry(registry);
    const codingModels = modelReg.findByCapability("coding");
    assert.equal(codingModels.length, 1);
    assert.equal(codingModels[0].modelId, "model-a");

    const visionModels = modelReg.findByCapability("vision");
    assert.equal(visionModels.length, 0);
  });

  it("findByProvider filters correctly", () => {
    const registry = new ProviderRegistry();
    const p1 = new MockProvider("p1", "openai", {
      accountResourceId: "acct1", providerId: "p1", accountIdentifier: "test", authenticationMethod: "mock", policyStatus: "ALLOWED", enabled: true, availableModels: ["m1"], quota: null, lastPolicyVerification: null,
    }, [{ modelId: "m1", providerId: "p1", providerKind: "openai", displayName: "M1", taskTypes: [], contextWindowTokens: 8000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.5, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: true }]);
    const p2 = new MockProvider("p2", "anthropic", {
      accountResourceId: "acct2", providerId: "p2", accountIdentifier: "test", authenticationMethod: "mock", policyStatus: "ALLOWED", enabled: true, availableModels: ["m2"], quota: null, lastPolicyVerification: null,
    }, [{ modelId: "m2", providerId: "p2", providerKind: "anthropic", displayName: "M2", taskTypes: [], contextWindowTokens: 8000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.5, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: true }]);

    registry.register(p1);
    registry.register(p2);
    const modelReg = new ModelRegistry(registry);
    const p1Models = modelReg.findByProvider("p1");
    assert.equal(p1Models.length, 1);
    assert.equal(p1Models[0].modelId, "m1");

    const p2Models = modelReg.findByProvider("p2");
    assert.equal(p2Models.length, 1);
    assert.equal(p2Models[0].modelId, "m2");
  });

  it("clearCache forces re-aggregation", () => {
    const registry = new ProviderRegistry();
    const provider = new MockProvider("p1", "openai", {
      accountResourceId: "acct", providerId: "p1", accountIdentifier: "test", authenticationMethod: "mock", policyStatus: "ALLOWED", enabled: true, availableModels: ["m1"], quota: null, lastPolicyVerification: null,
    }, [{ modelId: "m1", providerId: "p1", providerKind: "openai", displayName: "M1", taskTypes: [], contextWindowTokens: 8000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.5, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: true }]);

    registry.register(provider);
    const modelReg = new ModelRegistry(registry);
    assert.equal(modelReg.getAll().length, 1);

    // Register another provider after cache built
    const p2 = new MockProvider("p2", "anthropic", {
      accountResourceId: "acct2", providerId: "p2", accountIdentifier: "test", authenticationMethod: "mock", policyStatus: "ALLOWED", enabled: true, availableModels: ["m2"], quota: null, lastPolicyVerification: null,
    }, [{ modelId: "m2", providerId: "p2", providerKind: "anthropic", displayName: "M2", taskTypes: [], contextWindowTokens: 8000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.5, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: true }]);
    registry.register(p2);

    // Cache still has old data
    assert.equal(modelReg.getAll().length, 1);

    // After clear, it reflects new providers
    modelReg.clearCache();
    assert.equal(modelReg.getAll().length, 2);
  });
});

// ===========================================================================
// Capability Matching
// ===========================================================================

describe("difficultyToCapabilityRequirements", () => {
  it("returns empty requirements for simple tasks", () => {
    const reqs = difficultyToCapabilityRequirements({
      reasoningComplexity: "low",
      codingComplexity: "low",
      researchComplexity: "low",
      contextRequirements: "small",
    });
    assert.deepEqual(reqs, {});
  });

  it("requires coding for high coding complexity", () => {
    const reqs = difficultyToCapabilityRequirements({
      reasoningComplexity: "low",
      codingComplexity: "high",
      researchComplexity: "low",
      contextRequirements: "small",
    });
    assert.equal(reqs.coding, true);
  });

  it("does not require coding for medium coding complexity", () => {
    const reqs = difficultyToCapabilityRequirements({
      reasoningComplexity: "low",
      codingComplexity: "medium",
      researchComplexity: "low",
      contextRequirements: "small",
    });
    assert.equal(reqs.coding, undefined);
  });

  it("requires reasoning for high reasoning complexity", () => {
    const reqs = difficultyToCapabilityRequirements({
      reasoningComplexity: "high",
      codingComplexity: "low",
      researchComplexity: "low",
      contextRequirements: "small",
    });
    assert.equal(reqs.reasoning, true);
  });

  it("requires research for high research complexity", () => {
    const reqs = difficultyToCapabilityRequirements({
      reasoningComplexity: "low",
      codingComplexity: "low",
      researchComplexity: "high",
      contextRequirements: "small",
    });
    assert.equal(reqs.research, true);
  });

  it("does not require research for medium research complexity", () => {
    const reqs = difficultyToCapabilityRequirements({
      reasoningComplexity: "low",
      codingComplexity: "low",
      researchComplexity: "medium",
      contextRequirements: "small",
    });
    assert.equal(reqs.research, undefined);
  });

  it("requires long_context for large context requirement", () => {
    const reqs = difficultyToCapabilityRequirements({
      reasoningComplexity: "low",
      codingComplexity: "low",
      researchComplexity: "low",
      contextRequirements: "large",
    });
    assert.equal(reqs.long_context, true);
  });

  it("combines multiple requirements", () => {
    const reqs = difficultyToCapabilityRequirements({
      reasoningComplexity: "high",
      codingComplexity: "high",
      researchComplexity: "high",
      contextRequirements: "large",
    });
    assert.equal(reqs.coding, true);
    assert.equal(reqs.reasoning, true);
    assert.equal(reqs.research, true);
    assert.equal(reqs.long_context, true);
  });
});

describe("matchCapabilities", () => {
  const fullCaps = defaultCapabilities();
  fullCaps.coding = true;
  fullCaps.reasoning = true;
  fullCaps.research = true;
  fullCaps.long_context = true;

  it("matches when all required caps are present", () => {
    const result = matchCapabilities(fullCaps, { coding: true, reasoning: true });
    assert.ok(result.matched);
    assert.equal(result.missing.length, 0);
  });

  it("fails when a required cap is missing", () => {
    const caps = { ...defaultCapabilities(), coding: true };
    const result = matchCapabilities(caps, { coding: true, reasoning: true });
    assert.equal(result.matched, false);
    assert.deepEqual(result.missing, ["reasoning"]);
  });

  it("reports all missing capabilities", () => {
    const caps = defaultCapabilities();
    const result = matchCapabilities(caps, { coding: true, reasoning: true, research: true });
    assert.equal(result.matched, false);
    assert.ok(result.missing.includes("coding"));
    assert.ok(result.missing.includes("reasoning"));
    assert.ok(result.missing.includes("research"));
  });

  it("matches empty requirements", () => {
    const result = matchCapabilities(defaultCapabilities(), {});
    assert.ok(result.matched);
    assert.equal(result.missing.length, 0);
  });
});

// ===========================================================================
// Integration: Router with capability matching via createPhase1System
// ===========================================================================

describe("Router capability matching integration", () => {
  it("Scenario A - Simple task still routes to cheap model (backward compatible)", () => {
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

  it("Scenario B - Complex coding task routes to strong model with coding+reasoning", () => {
    const system = createPhase1System();
    const intake = system.intake.createMission({
      objective: "Build a complex architecture multi-agent production coding system",
      requiredOutput: "Source code"
    });
    const difficulty = system.difficulty.assess(intake.mission!);
    const plan = system.router.buildResourcePlan(intake.mission!, difficulty);
    assert.ok(plan.selected);
    // Should route to one of the strong models that have both coding and reasoning capabilities
    assert.ok(["mock-openai-strong", "mock-anthropic-strong"].includes(plan.selected.modelId));
  });

  it("low-capability model is blocked for complex tasks via capability filter", () => {
    const system = createPhase1System();
    const intake = system.intake.createMission({
      objective: "Build a complex architecture multi-agent production coding system",
      requiredOutput: "Source code"
    });
    const difficulty = system.difficulty.assess(intake.mission!);
    const plan = system.router.buildResourcePlan(intake.mission!, difficulty);

    // mock-openai-cheap should NOT appear in legalCandidates because it lacks reasoning
    const cheapInCandidates = plan.legalCandidates.find((c) => c.modelId === "mock-openai-cheap");
    assert.equal(cheapInCandidates, undefined);

    // blockedReasons should mention missing capabilities
    const hasCapabilityBlock = plan.blockedReasons.some((r) => r.includes("يفتقد للقدرات") || r.includes("reasoning"));
    assert.ok(hasCapabilityBlock);
  });

  it("fallbackRoutes respects capability requirements", () => {
    const system = createPhase1System();
    const intake = system.intake.createMission({
      objective: "Build a complex architecture multi-agent production coding system",
      requiredOutput: "Source code"
    });
    const difficulty = system.difficulty.assess(intake.mission!);
    const plan = system.router.buildResourcePlan(intake.mission!, difficulty);
    assert.ok(plan.selected);

    // Fallback routes should also exclude low-capability models
    const fallbacks = system.router.fallbackRoutes(plan.selected, difficulty);
    for (const fb of fallbacks) {
      assert.notEqual(fb.modelId, "mock-openai-cheap");
    }
  });
});

// ===========================================================================
// Edge Cases
// ===========================================================================

describe("Edge Cases — ProviderRegistry", () => {
  it("empty registry returns empty list, undefined get, false has", () => {
    const registry = new ProviderRegistry();
    assert.equal(registry.size, 0);
    assert.deepEqual(registry.list(), []);
    assert.equal(registry.get("anything"), undefined);
    assert.equal(registry.has("anything"), false);
  });

  it("register after unregister allows re-registration", () => {
    const registry = new ProviderRegistry();
    const provider = new MockProvider("reuse", "openai", {
      accountResourceId: "acct", providerId: "reuse", accountIdentifier: "test", authenticationMethod: "mock", policyStatus: "ALLOWED", enabled: true, availableModels: [], quota: null, lastPolicyVerification: null,
    }, []);

    registry.register(provider);
    assert.equal(registry.size, 1);
    registry.unregister("reuse");
    assert.equal(registry.size, 0);

    // Can re-register after unregister
    registry.register(provider);
    assert.equal(registry.size, 1);
  });
});

describe("Edge Cases — ModelRegistry", () => {
  it("empty provider registry returns empty model list", () => {
    const registry = new ProviderRegistry();
    const modelReg = new ModelRegistry(registry);
    assert.deepEqual(modelReg.getAll(), []);
    assert.equal(modelReg.findById("anything"), undefined);
    assert.deepEqual(modelReg.findByCapability("coding"), []);
    assert.deepEqual(modelReg.findByProvider("anything"), []);
  });

  it("duplicate modelId across providers — findById returns first match", () => {
    const registry = new ProviderRegistry();

    const p1 = new MockProvider("p1", "openai", {
      accountResourceId: "acct1", providerId: "p1", accountIdentifier: "test", authenticationMethod: "mock", policyStatus: "ALLOWED", enabled: true, availableModels: ["shared-model"], quota: null, lastPolicyVerification: null,
    }, [{ modelId: "shared-model", providerId: "p1", providerKind: "openai", displayName: "P1 Shared", taskTypes: [], contextWindowTokens: 8000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.5, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: true }]);

    const p2 = new MockProvider("p2", "anthropic", {
      accountResourceId: "acct2", providerId: "p2", accountIdentifier: "test", authenticationMethod: "mock", policyStatus: "ALLOWED", enabled: true, availableModels: ["shared-model"], quota: null, lastPolicyVerification: null,
    }, [{ modelId: "shared-model", providerId: "p2", providerKind: "anthropic", displayName: "P2 Shared", taskTypes: [], contextWindowTokens: 16000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.5, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: true }]);

    registry.register(p1);
    registry.register(p2);

    const modelReg = new ModelRegistry(registry);
    const all = modelReg.getAll();
    assert.equal(all.length, 2);
    assert.equal(all[0].providerId, "p1");
    assert.equal(all[1].providerId, "p2");

    // findById returns first registered match
    const found = modelReg.findById("shared-model");
    assert.ok(found);
    assert.equal(found.providerId, "p1");

    // findByProvider still finds the correct model
    const p2Models = modelReg.findByProvider("p2");
    assert.equal(p2Models.length, 1);
    assert.equal(p2Models[0].modelId, "shared-model");
  });

  it("unknown capability is treated as unsupported", () => {
    const registry = new ProviderRegistry();
    const provider = new MockProvider("p1", "openai", {
      accountResourceId: "acct", providerId: "p1", accountIdentifier: "test", authenticationMethod: "mock", policyStatus: "ALLOWED", enabled: true, availableModels: ["m1"], quota: null, lastPolicyVerification: null,
    }, [{ modelId: "m1", providerId: "p1", providerKind: "openai", displayName: "M1", taskTypes: [], contextWindowTokens: 8000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.5, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: true }]);

    registry.register(provider);
    const modelReg = new ModelRegistry(registry);
    const m1 = modelReg.findById("m1")!;
    assert.equal(m1.capabilities.image_generation, false);
    assert.equal(m1.capabilities.web_search, false);
    assert.equal(m1.capabilities.vision, false);
  });
});

describe("Edge Cases — Router capability blocking", () => {
  it("all models lack required capability → no selection, blockedReasons contain capability failures", () => {
    const system = createPhase1System();
    // Use a difficulty that requires coding=high + reasoning=high.
    // Only strong models (openai-strong, anthropic-strong) have both.
    // Exhaust their quota to force no selection, then all routes blocked.
    for (const p of system.providers) {
      const acct = p.getAccount();
      if (acct.quota) {
        // Exhaust all quota
        acct.quota.tpmRemaining = 0;
        // Store back
        if ("setAccount" in p && typeof (p as any).setAccount === "function") {
          (p as any).setAccount(acct);
        }
      }
    }

    const intake = system.intake.createMission({
      objective: "Build a complex architecture multi-agent production coding system",
      requiredOutput: "Source code"
    });
    const difficulty = system.difficulty.assess(intake.mission!);
    const plan = system.router.buildResourcePlan(intake.mission!, difficulty);

    // Now all models are blocked by quota (not capability)
    // But we can also test capability failure: inject a difficulty that requires research=high
    // researchComplexity is "high" only when both research AND complex keywords match
    const intake2 = system.intake.createMission({
      objective: "Build a complex distributed research system with official citations for literature review of security protocols",
      requiredOutput: "Research analysis"
    });
    const difficulty2 = system.difficulty.assess(intake2.mission!);
    const plan2 = system.router.buildResourcePlan(intake2.mission!, difficulty2);

    // No model should have research=true (only gemini has it, but UNKNOWN policy blocks it)
    assert.equal(plan2.selected, null);
    assert.equal(plan2.legalCandidates.length, 0);

    const hasCapBlock = plan2.blockedReasons.some((r) => r.includes("قدرات"));
    assert.ok(hasCapBlock);
  });

  it("fallbackRoutes respects context window size", () => {
    const system = createPhase1System();
    const intake = system.intake.createMission({
      objective: "Build a complex architecture multi-agent production coding system",
      requiredOutput: "Source code"
    });
    const difficulty = system.difficulty.assess(intake.mission!);
    const plan = system.router.buildResourcePlan(intake.mission!, difficulty);
    assert.ok(plan.selected);

    // mock-local-small has contextWindow=4096 which is likely too small
    const fallbacks = system.router.fallbackRoutes(plan.selected, difficulty);
    for (const fb of fallbacks) {
      const provider = system.providers.find((p) => p.providerId === fb.providerId);
      const model = provider?.listModels().find((m) => m.modelId === fb.modelId);
      if (model) {
        assert.ok(
          model.contextWindowTokens >= difficulty.expectedInputTokens + difficulty.expectedOutputTokens,
          `Fallback ${fb.modelId} context window ${model.contextWindowTokens} < required ${difficulty.expectedInputTokens + difficulty.expectedOutputTokens}`
        );
      }
    }
  });

  it("available=false model is not selected", () => {
    const provider = new MockProvider("test", "openai", {
      accountResourceId: "acct", providerId: "test", accountIdentifier: "test", authenticationMethod: "mock", policyStatus: "ALLOWED", enabled: true, availableModels: ["good", "bad"], quota: { quotaSnapshotId: "q", providerId: "test", accountResourceId: "acct", capturedAt: new Date().toISOString(), rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000, rpmRemaining: 100, tpmRemaining: 100000, rpdRemaining: 1000, creditsRemaining: null, resetAt: new Date(Date.now() + 3600000).toISOString(), source: "mock", confidence: "high" }, lastPolicyVerification: null,
    }, [
      { modelId: "good", providerId: "test", providerKind: "openai", displayName: "Good", taskTypes: [], contextWindowTokens: 32000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.5, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: true },
      { modelId: "bad", providerId: "test", providerKind: "openai", displayName: "Bad", taskTypes: [], contextWindowTokens: 32000, supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: false }, inputCostPerMillion: 0, outputCostPerMillion: 0, latencyMs: 100, qualityScore: 0.5, reliabilityScore: 0.5, policyStatus: "ALLOWED", available: false },
    ]);

    const testPolicy: import("../src/core/types.ts").ProviderPolicy = {
      providerId: "test", policyStatus: "ALLOWED", multipleAccounts: "ALLOWED", freeQuotaAccumulation: "ALLOWED", apiAutomation: "ALLOWED", browserAutomation: "ALLOWED", accountSwitching: "ALLOWED", apiKeyUsage: "ALLOWED", freeTierRestrictions: "", policyUrls: [], evidenceSummary: "", lastCheckedAt: "2026-07-31", reviewRequiredBeforeUse: false,
    };

    const router = new ModelRouter([provider], new PolicyEngine([testPolicy]));
    const plan = router.buildResourcePlan(
      { taskId: "t1", objective: "test", requiredOutput: "text", context: "", constraints: [], resources: [], knownUnknowns: [], openQuestions: [], riskLevel: "low" as const, interfaceMode: "simple" as const },
      { reasoningComplexity: "low", codingComplexity: "low", researchComplexity: "low", contextRequirements: "small", toolComplexity: "none", uncertainty: "low", risk: "low", expectedInputTokens: 100, expectedOutputTokens: 100, expectedToolCalls: 1 }
    );

    assert.ok(plan.blockedReasons.some((r) => r.includes("bad") && r.includes("غير متاح")));
    assert.equal(plan.selected?.modelId, "good");
  });
});

// ===========================================================================
// ProviderRegistry + ModelRegistry with createPhase1System providers
// ===========================================================================

describe("ProviderRegistry + ModelRegistry with real providers", () => {
  it("register all providers from createPhase1System", () => {
    const system = createPhase1System();
    const registry = new ProviderRegistry();
    for (const provider of system.providers) {
      registry.register(provider);
    }
    assert.ok(registry.size >= 6);
    assert.ok(registry.has("mock-openai"));
    assert.ok(registry.has("mock-anthropic"));
    assert.ok(registry.has("mock-gemini"));
    assert.ok(registry.has("mock-openrouter"));

    const modelReg = new ModelRegistry(registry);
    const all = modelReg.getAll();
    // Should have all models from all providers
    assert.ok(all.length >= 7);
    assert.ok(all.some((m) => m.modelId === "mock-openai-cheap"));
    assert.ok(all.some((m) => m.modelId === "mock-openai-strong"));
    assert.ok(all.some((m) => m.modelId === "mock-anthropic-strong"));
  });

  it("model capabilities are correctly derived", () => {
    const system = createPhase1System();
    const registry = new ProviderRegistry();
    for (const provider of system.providers) {
      registry.register(provider);
    }
    const modelReg = new ModelRegistry(registry);

    const cheap = modelReg.findById("mock-openai-cheap");
    assert.ok(cheap);
    // cheap model has quality 0.62 and no coding support => coding=false, reasoning=false
    assert.equal(cheap.capabilities.coding, false);
    assert.equal(cheap.capabilities.reasoning, false);

    const strong = modelReg.findById("mock-openai-strong");
    assert.ok(strong);
    assert.equal(strong.capabilities.coding, true);
    assert.equal(strong.capabilities.reasoning, true);
    // quality 0.9 >= 0.85 => high_quality
    assert.equal(strong.capabilities.high_quality, true);
  });
});
