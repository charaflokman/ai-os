import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPhase2System } from "../src/core/system.ts";
import type { ProviderAdapter } from "../src/providers/types.ts";

// ===========================================================================
// Phase 10 — provider capability accuracy: what a model advertises through
// listModels() must match what getCapabilities() claims, for every registered
// provider (mock and real), with no network access.
// ===========================================================================

function allProviders(): ProviderAdapter[] {
  return createPhase2System().providers;
}

function providerModels(provider: ProviderAdapter): Array<{ modelId: string; taskTypes: string[]; supports: { tools: boolean; structuredOutput: boolean; vision: boolean; citations: boolean; code: boolean }; contextWindowTokens: number }> {
  return provider.listModels();
}

describe("Phase 10 — A. capability vs catalog consistency (all providers)", () => {
  it("A1. coding: getCapabilities().coding equals the catalog supports.code", () => {
    for (const provider of allProviders()) {
      for (const model of providerModels(provider)) {
        const caps = provider.getCapabilities(model.modelId);
        assert.equal(caps.coding, model.supports.code, `${provider.providerId}/${model.modelId}: coding must equal supports.code`);
      }
    }
  });

  it("A2. tool_calling and structured_output mirror the catalog supports flags", () => {
    for (const provider of allProviders()) {
      for (const model of providerModels(provider)) {
        const caps = provider.getCapabilities(model.modelId);
        assert.equal(caps.tool_calling, model.supports.tools, `${provider.providerId}/${model.modelId}: tool_calling`);
        assert.equal(caps.structured_output, model.supports.structuredOutput, `${provider.providerId}/${model.modelId}: structured_output`);
      }
    }
  });

  it("A3. vision mirrors the catalog supports.vision", () => {
    for (const provider of allProviders()) {
      for (const model of providerModels(provider)) {
        const caps = provider.getCapabilities(model.modelId);
        assert.equal(caps.vision, model.supports.vision, `${provider.providerId}/${model.modelId}: vision`);
      }
    }
  });

  it("A4. research: the capability matches the advertised taskTypes (research ⇒ catalog advertises research)", () => {
    for (const provider of allProviders()) {
      for (const model of providerModels(provider)) {
        const caps = provider.getCapabilities(model.modelId);
        const advertisesResearch = model.taskTypes.includes("research");
        assert.equal(caps.research, advertisesResearch, `${provider.providerId}/${model.modelId}: research must match taskTypes`);
      }
    }
  });

  it("A5. coding claims are backed by task types (no phantom coding models)", () => {
    for (const provider of allProviders()) {
      for (const model of providerModels(provider)) {
        const caps = provider.getCapabilities(model.modelId);
        if (caps.coding) {
          assert.ok(
            model.taskTypes.includes("coding") || model.taskTypes.includes("architecture") || model.taskTypes.includes("complex"),
            `${provider.providerId}/${model.modelId}: coding capability must be backed by coding-ish task types, got ${JSON.stringify(model.taskTypes)}`
          );
        }
      }
    }
  });

  it("A6. real providers: reasoning is backed by catalog task types (Gemini excluded — quality-proxy heuristic, documented)", () => {
    for (const provider of allProviders()) {
      if (provider.providerId.startsWith("mock-") || provider.providerId === "gemini") continue;
      for (const model of providerModels(provider)) {
        const caps = provider.getCapabilities(model.modelId);
        assert.equal(caps.reasoning, model.taskTypes.includes("reasoning"), `${provider.providerId}/${model.modelId}: reasoning must match supportsReasoning-derived taskTypes`);
      }
    }
  });
});

describe("Phase 10 — B. flags that must never be true (documented reality)", () => {
  it("B1. image_generation is never claimed by any registered model", () => {
    for (const provider of allProviders()) {
      for (const model of providerModels(provider)) {
        const caps = provider.getCapabilities(model.modelId);
        assert.equal(caps.image_generation, false, `${provider.providerId}/${model.modelId}: image_generation must be false`);
      }
    }
  });

  it("B2. web_search is only claimed by the Gemini provider (native grounding)", () => {
    for (const provider of allProviders()) {
      for (const model of providerModels(provider)) {
        const caps = provider.getCapabilities(model.modelId);
        if (provider.providerId === "gemini") {
          assert.equal(caps.web_search, true, `${provider.providerId}/${model.modelId}: Gemini native grounding advertises web_search`);
        } else {
          assert.equal(caps.web_search, false, `${provider.providerId}/${model.modelId}: web_search must be false without native grounding`);
        }
      }
    }
  });
});

describe("Phase 10 — C. routing maturity invariants", () => {
  it("C1. every legal route in a plan carries a reason, bounded fallback list and non-negative estimates", () => {
    const system = createPhase2System();
    const mission = {
      taskId: "t_c1",
      objective: "اكتب تقريرا قصيرا",
      successCriteria: ["اكتمال"],
      context: "",
      requiredOutput: "تقرير",
      constraints: [],
      resources: [],
      deadline: null,
      qualityTarget: "balanced",
      riskLevel: "low",
      userApprovalPolicy: "autonomous_low_risk",
      knownUnknowns: [],
      openQuestions: [],
    };
    const difficulty = {
      expectedInputTokens: 400,
      expectedOutputTokens: 200,
      reasoningComplexity: "low",
      codingComplexity: "low",
      researchComplexity: "low",
      contextRequirements: "standard",
    } as const;
    const plan = system.router.buildResourcePlan(mission, difficulty);
    assert.ok(plan.legalCandidates.length > 0, "simple task must have legal candidates");
    for (const route of plan.legalCandidates) {
      assert.ok(route.reason.length > 0);
      assert.ok(route.estimatedInputTokens >= 0);
      assert.ok(route.estimatedOutputTokens >= 0);
      assert.ok(route.estimatedCostUsd >= 0);
      assert.ok(Array.isArray(route.fallbackModelIds));
      assert.ok(route.fallbackModelIds.length <= 3);
      assert.ok(!route.fallbackModelIds.includes(route.modelId), "fallback list must never include the primary model");
    }
  });

  it("C2. the mock catalog remains internally consistent after capability corrections", () => {
    const system = createPhase2System();
    for (const provider of system.providers) {
      if (!provider.providerId.startsWith("mock-")) continue;
      for (const model of provider.listModels()) {
        const caps = provider.getCapabilities(model.modelId);
        const name = `${provider.providerId}/${model.modelId}`;
        assert.equal(typeof caps.coding, "boolean", name);
        if (model.modelId === "mock-openai-cheap" || model.modelId === "mock-openrouter-cheap" || model.modelId === "mock-local-small") {
          assert.equal(caps.coding, false, `${name}: weak mock models must not claim coding`);
          assert.equal(caps.reasoning, false, `${name}: weak mock models must not claim reasoning`);
          assert.equal(caps.high_quality, false, `${name}: weak mock models must not claim high_quality`);
        }
      }
    }
  });
});
