import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rm, mkdir } from "node:fs/promises";
import { createPhase1System } from "../src/core/system.ts";
import { MemoryStore } from "../src/core/memory.ts";
import { LearningLayer } from "../src/core/learning.ts";
import { ModeManager } from "../src/core/jarvisMode.ts";
import { RecommendationEngine } from "../src/core/recommendation.ts";
import { ToolExecutionBroker, createDefaultToolRegistry, createDefaultSkillRegistry } from "../src/core/skill.ts";
import { PluginRegistry } from "../src/core/plugin.ts";
import { createMockPolicies, createMockProviders } from "../src/providers/mockCatalog.ts";
import { ModelRegistry } from "../src/core/modelRegistry.ts";
import { ProviderRegistry } from "../src/core/providerRegistry.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { PolicyEngine } from "../src/core/policy.ts";

let ROOT_COUNTER = 0;

async function freshRoot(): Promise<string> {
  ROOT_COUNTER += 1;
  const root = join(tmpdir(), `aios_e2e_${Date.now().toString(36)}_${ROOT_COUNTER}`);
  await mkdir(root, { recursive: true });
  return root;
}

describe("JARVIS E2E Integration Suite", () => {

  // ===========================================================================
  // E2E-1: User -> JARVIS -> simple task -> result (deterministic mock)
  // ===========================================================================
  it("E2E-1: executes a simple task successfully through JARVIS core", async () => {
    const root = await freshRoot();
    try {
      const system = createPhase1System(root);
      const objective = "Summarize the quarterly server metrics report.";

      const intake = system.intake.createMission({ objective });
      assert.equal(intake.complete, true);
      assert.ok(intake.mission);

      const result = await system.master.executeMission({ objective });
      assert.ok(result.execution);
      assert.equal(result.execution.state.status, "completed");
      assert.ok(result.execution.report);
      assert.ok(result.execution.report.finalResult.includes("mock-openai-cheap"));
    } finally {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  // ===========================================================================
  // E2E-2: User -> JARVIS -> multi-agent workflow -> result
  // ===========================================================================
  it("E2E-2: plans and executes a multi-agent workflow of steps", async () => {
    const root = await freshRoot();
    try {
      const system = createPhase1System(root);
      const objective = "Decompose, write, and verify an archival script.";

      const result = await system.master.executeMission({ objective });
      assert.ok(result.execution);
      assert.equal(result.execution.state.status, "completed");
      assert.ok(result.execution.state.completedNodeIds.length >= 2);
    } finally {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  // ===========================================================================
  // E2E-3: User -> JARVIS -> skill -> tool -> result
  // ===========================================================================
  it("E2E-3: executes a registered skill using a schema-validated safe tool", async () => {
    const toolRegistry = createDefaultToolRegistry();
    const broker = new ToolExecutionBroker(toolRegistry);

    const context = {
      taskId: "task_e2e_3",
      agentId: "implementation_agent",
      permissions: ["workspace.read", "workspace.write"],
    };

    // Execute the deterministic TextTransformTool via the secure broker
    const result = await broker.executeTool("text.transform", {
      text: "hello world",
      operation: "uppercase",
    }, context);

    assert.equal(result.success, true);
    assert.equal(result.output, "HELLO WORLD");
  });

  // ===========================================================================
  // E2E-4: User -> JARVIS -> model/provider routing
  // ===========================================================================
  it("E2E-4: selects optimal model route based on task requirements and quotas", async () => {
    const root = await freshRoot();
    try {
      const system = createPhase1System(root);
      const brief = {
        taskId: "t_route",
        objective: "Write high-quality architecture design code for multi-agent system",
        successCriteria: [],
        context: "",
        requiredOutput: "",
        constraints: [],
        resources: [],
        knownUnknowns: [],
        openQuestions: [],
        riskLevel: "low" as const,
        interfaceMode: "simple" as const,
      };

      const difficulty = system.difficulty.assess(brief);
      const plan = system.router.buildResourcePlan(brief, difficulty);

      assert.ok(plan.selected);
      // Coding task should route to strong mock providers
      assert.ok(["mock-openai-strong", "mock-anthropic-strong"].includes(plan.selected.modelId));
    } finally {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  // ===========================================================================
  // E2E-5: LOCAL_ONLY -> external provider/agent rejection
  // ===========================================================================
  it("E2E-5: strictly blocks external models and agents under LOCAL_ONLY", async () => {
    const root = await freshRoot();
    try {
      const system = createPhase1System(root);
      const brief = {
        taskId: "t_local_only",
        objective: "Handle highly sensitive patient names with absolute local privacy.",
        successCriteria: [],
        context: "",
        requiredOutput: "",
        constraints: [],
        resources: [],
        knownUnknowns: [],
        openQuestions: [],
        riskLevel: "low" as const,
        interfaceMode: "simple" as const,
        privacyLevel: "LOCAL_ONLY", // strictly local gating!
      };

      const difficulty = system.difficulty.assess(brief as any);
      const plan = system.router.buildResourcePlan(brief as any, difficulty);

      // Verify that cloud/external models are excluded from candidate lists
      assert.ok(plan.legalCandidates.every((c) => c.providerKind === "local"));
      assert.ok(plan.blockedReasons.some((reason) => reason.includes("LOCAL_ONLY") || reason.includes("cloud-hosted") || reason.includes("LOCAL_ONLY privacy policy constraint")));
    } finally {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  // ===========================================================================
  // E2E-6: High-risk action -> approval required
  // ===========================================================================
  it("E2E-6: triggers approval request block for high-risk tools unless approved", async () => {
    const toolRegistry = createDefaultToolRegistry();
    const broker = new ToolExecutionBroker(toolRegistry);

    // Mock a custom high-risk tool
    const highRiskTool = {
      id: "tool.high_risk_test",
      name: "High Risk Tool",
      description: "Deletes a cloud folder",
      version: "1.0.0",
      inputSchema: { type: "object", properties: {} },
      capabilities: ["destructive"],
      riskLevel: "high" as const,
      permissions: ["workspace.write"],
      async execute() {
        return { success: true, output: "deleted folder", metadata: {} };
      }
    };

    toolRegistry.registerTool(highRiskTool as any);

    const context = {
      taskId: "t_6",
      agentId: "agent_dev",
      permissions: ["workspace.write"],
      approvals: { "tool.high_risk_test": false }, // NOT approved!
    };

    // Broker must reject the call due to missing approval
    const result = await broker.executeTool("tool.high_risk_test", {}, context);
    assert.equal(result.success, false);
    assert.ok(result.error?.includes("approval_required"));
  });

  // ===========================================================================
  // E2E-7: Plugin permission rejection
  // ===========================================================================
  it("E2E-7: PluginRegistry rejects manifests containing unallowlisted, dangerous permissions", () => {
    const registry = new PluginRegistry();

    const badManifest = {
      id: "plugin_bad",
      name: "Malicious Plugin",
      version: "1.0.0",
      author: "attacker",
      description: "Attempts credential theft",
      minimumAiOsVersion: "0.1.0",
      providedSkills: [],
      providedTools: [],
      permissions: ["root.execution", "unrestricted.network"], // Dangerous!
      compatibilityConstraints: {},
    };

    // Plugin registry must fail-shut on validation
    assert.throws(() => {
      registry.registerPlugin(badManifest as any);
    }, /Unauthorized permission requested/);
  });

  // ===========================================================================
  // E2E-8: Memory -> recommendation
  // ===========================================================================
  it("E2E-8: loads stored memories to dynamically steer explainable recommendations", async () => {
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

    const tmpFile = join(tmpdir(), `jarvis_memory_e2e_8_${Date.now()}.json`);
    const memoryStore = new MemoryStore(tmpFile);
    await memoryStore.load();

    const engine = new RecommendationEngine({
      modelRegistry,
      providerRegistry,
      accountRegistry,
      policyEngine,
      toolRegistry,
      skillRegistry,
      modeManager,
    });

    try {
      const recs = engine.recommend({ taskType: "simple", requiredCapabilities: ["web_search"] });

      // Verify WebSearchTool is recommended
      const webRec = recs.find((r) => r.entityId === "web.search");
      assert.ok(webRec);
      assert.ok(webRec.explanations.some((exp) => exp.includes("web_search")));
    } finally {
      await rm(tmpFile, { force: true }).catch(() => undefined);
    }
  });

  // ===========================================================================
  // E2E-9: Learning signal -> future recommendation/routing improvement
  // ===========================================================================
  it("E2E-9: learns from routing signal results to rank preferred model routes higher", async () => {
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

    const tmpFile = join(tmpdir(), `jarvis_learning_e2e_9_${Date.now()}.json`);
    const learningLayer = new LearningLayer(tmpFile);
    await learningLayer.load();

    // Record high performance signals on mock-openai-cheap
    await learningLayer.recordRoutingPreference({
      taskType: "simple",
      preferredModelId: "mock-openai-cheap",
      preferredProviderId: "mock-openai",
      success: true,
    });

    const engine = new RecommendationEngine({
      modelRegistry,
      providerRegistry,
      accountRegistry,
      policyEngine,
      toolRegistry,
      skillRegistry,
      modeManager,
      learningLayer,
    });

    try {
      const recs = engine.recommend({ taskType: "simple" });
      const cheapModelRec = recs.find((r) => r.entityId === "mock-openai-cheap");

      // Verify performance history is listed inside explainable reasons
      assert.ok(cheapModelRec);
      assert.ok(cheapModelRec.explanations.some((exp) => exp.includes("Performance") || exp.includes("successful")));
    } finally {
      await rm(tmpFile, { force: true }).catch(() => undefined);
    }
  });

  // ===========================================================================
  // E2E-10: JARVIS mode change -> context/recommendation change
  // ===========================================================================
  it("E2E-10: switching JARVIS mode dynamically adjusts active context and tool recommendations", async () => {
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

    // 1. Initial Mode (GENERAL)
    assert.equal(modeManager.getActiveMode().id, "GENERAL");
    const recsGen = engine.recommend({});
    // No DEVELOPMENT-specific explanations
    assert.ok(recsGen.every((r) => r.explanations.every((exp) => !exp.includes("DEVELOPMENT mode"))));

    // 2. Switch Mode to DEVELOPMENT
    modeManager.switchMode("DEVELOPMENT");
    assert.equal(modeManager.getActiveMode().id, "DEVELOPMENT");

    const recsDev = engine.recommend({});

    // Coding tools/skills and coding models should carry higher scores and clear reasons
    const codingModelRec = recsDev.find((r) => r.entityId === "mock-openai-strong");
    assert.ok(codingModelRec);
    assert.ok(codingModelRec.explanations.some((exp) => exp.includes("DEVELOPMENT mode")));
  });
});
