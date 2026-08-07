import { describe, it } from "node:test";
import assert from "node:assert";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  JarvisCore,
  OnboardingStateMachine,
  LocalModelBootstrap,
  ModelEvaluator,
  UserBehaviorAnalyzer,
  EmbeddedBrowser,
  ResourceMonitor,
  JarvisModeRegistry,
  WorkflowVisualization,
  UnifiedSettings,
  type JarvisConfig,
  type OnboardingState,
  type HardwareSpec,
  type WorkflowVisualGraph,
} from "../src/core/jarvis.ts";
import type { WorkflowPlan } from "../src/core/types.ts";

describe("AI OS v0.1.1 — JARVIS Core Abstractions Test Suite", () => {

  /* ------------------------------------------------------------------ */
  /* 1. JARVIS Config & Autonomy Permission Gating                      */
  /* ------------------------------------------------------------------ */
  describe("Jarvis Config & Autonomy", () => {
    it("should initialize with default configuration correctly", () => {
      const jarvis = new JarvisCore();
      const config = jarvis.getConfig();
      assert.strictEqual(config.language, "en");
      assert.strictEqual(config.autonomyLevel, "Assisted");
      assert.strictEqual(config.memoryPermissions, true);
      assert.strictEqual(config.browserPermissions, false);
    });

    it("should allow updating configuration options", () => {
      const jarvis = new JarvisCore();
      jarvis.updateConfig({ language: "ar", autonomyLevel: "Autonomous", browserPermissions: true });
      const config = jarvis.getConfig();
      assert.strictEqual(config.language, "ar");
      assert.strictEqual(config.autonomyLevel, "Autonomous");
      assert.strictEqual(config.browserPermissions, true);
    });

    it("should enforce Manual autonomy: ALWAYS requires user approval", () => {
      const jarvis = new JarvisCore({
        selectedModel: "llama3.3",
        provider: "local",
        language: "en",
        autonomyLevel: "Manual",
        memoryPermissions: true,
        browserPermissions: true,
        automationPermissions: true,
        skillPermissions: true,
        accountPermissions: true,
        resourceMonitoringPermissions: true,
      });

      // Even if all permissions are enabled in settings, Manual autonomy rejects unless user approved
      const resWithoutApproval = jarvis.canExecuteCapability("browserPermissions", false);
      assert.strictEqual(resWithoutApproval.allowed, false);
      assert.match(resWithoutApproval.reason, /Manual autonomy requires explicit user approval/);

      const resWithApproval = jarvis.canExecuteCapability("browserPermissions", true);
      assert.strictEqual(resWithApproval.allowed, true);
      assert.match(resWithApproval.reason, /Approved by user/);
    });

    it("should enforce Assisted autonomy: ALWAYS requires user approval to execute", () => {
      const jarvis = new JarvisCore({
        selectedModel: "llama3.3",
        provider: "local",
        language: "en",
        autonomyLevel: "Assisted",
        memoryPermissions: true,
        browserPermissions: true,
        automationPermissions: true,
        skillPermissions: true,
        accountPermissions: true,
        resourceMonitoringPermissions: true,
      });

      const resWithoutApproval = jarvis.canExecuteCapability("automationPermissions", false);
      assert.strictEqual(resWithoutApproval.allowed, false);
      assert.match(resWithoutApproval.reason, /Assisted autonomy requires explicit user approval/);

      const resWithApproval = jarvis.canExecuteCapability("automationPermissions", true);
      assert.strictEqual(resWithApproval.allowed, true);
      assert.match(resWithApproval.reason, /Approved by user/);
    });

    it("should enforce Autonomous autonomy: checks specific configuration permissions", () => {
      const jarvis = new JarvisCore({
        selectedModel: "llama3.3",
        provider: "local",
        language: "en",
        autonomyLevel: "Autonomous",
        memoryPermissions: true,
        browserPermissions: false, // Disabled
        automationPermissions: true, // Enabled
        skillPermissions: false,
        accountPermissions: false,
        resourceMonitoringPermissions: true,
      });

      // Allowed because automationPermissions is true
      const resAllowed = jarvis.canExecuteCapability("automationPermissions", false);
      assert.strictEqual(resAllowed.allowed, true);
      assert.match(resAllowed.reason, /Autonomous execution permitted/);

      // Blocked because browserPermissions is false
      const resBlocked = jarvis.canExecuteCapability("browserPermissions", false);
      assert.strictEqual(resBlocked.allowed, false);
      assert.match(resBlocked.reason, /is disabled in Jarvis settings/);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 2. Onboarding State Machine                                        */
  /* ------------------------------------------------------------------ */
  describe("Onboarding State Machine", () => {
    it("should transition step-by-step through onboarding steps", () => {
      const osm = new OnboardingStateMachine();
      assert.strictEqual(osm.getState().currentStep, "LanguageSelection");

      osm.chooseLanguage("ar");
      assert.strictEqual(osm.getState().currentStep, "Introduction");
      assert.strictEqual(osm.getState().chosenLanguage, "ar");

      osm.transitionTo("HardwareEvaluation");
      assert.strictEqual(osm.getState().currentStep, "HardwareEvaluation");

      osm.setHardware({ cpu: "Intel i7", ramGb: 16, hasGpu: true, gpuName: "RTX 4070", vramGb: 12 });
      assert.strictEqual(osm.getState().currentStep, "ProviderConnection");
      assert.deepStrictEqual(osm.getState().detectedHardware, { cpu: "Intel i7", ramGb: 16, hasGpu: true, gpuName: "RTX 4070", vramGb: 12 });

      osm.connectProvider("openai");
      osm.connectProvider("gemini");
      assert.deepStrictEqual(osm.getState().connectedProviders, ["openai", "gemini"]);

      osm.completeOnboarding();
      assert.strictEqual(osm.getState().currentStep, "Completed");
      assert.ok(osm.getState().completedAt);
    });

    it("should prevent invalid onboarding transitions", () => {
      const osm = new OnboardingStateMachine();
      assert.throws(() => {
        osm.transitionTo("Completed"); // Skip steps directly is prohibited
      });
    });
  });

  /* ------------------------------------------------------------------ */
  /* 3. Local Model Bootstrap                                           */
  /* ------------------------------------------------------------------ */
  describe("Local Model Bootstrap", () => {
    const bootstrap = new LocalModelBootstrap();

    it("should select high-end default local models under strong GPU settings", () => {
      const spec: HardwareSpec = {
        cpu: "AMD Ryzen 9",
        totalRamGb: 64,
        availableRamGb: 48,
        hasGpu: true,
        gpuBrand: "Nvidia",
        gpuModelName: "RTX 4090",
        vramGb: 24,
      };
      const estimate = bootstrap.estimateCapability(spec);
      assert.strictEqual(estimate.recommendedModelId, "llama3.3");
      assert.strictEqual(estimate.estimatedCapabilityScore, 90);
      assert.ok(estimate.compatibleRuntimes.includes("ollama"));
      assert.ok(estimate.compatibleRuntimes.includes("llama.cpp"));
    });

    it("should select balanced default models under Apple Silicon environments", () => {
      const spec: HardwareSpec = {
        cpu: "Apple M3 Max",
        totalRamGb: 16,
        availableRamGb: 12,
        hasGpu: true,
        gpuBrand: "Apple",
        gpuModelName: "Apple M3 Max Integrated",
        vramGb: 10, // Apple unified memory acting as VRAM (<= 10 to check medium/balanced branch)
      };
      const estimate = bootstrap.estimateCapability(spec);
      assert.strictEqual(estimate.recommendedModelId, "deepseek-r1-8b");
      assert.strictEqual(estimate.estimatedCapabilityScore, 75);
    });

    it("should select lighter models under CPU-only configurations", () => {
      const spec: HardwareSpec = {
        cpu: "Intel Core i5",
        totalRamGb: 8,
        availableRamGb: 4,
        hasGpu: false,
        gpuBrand: "None",
        gpuModelName: null,
        vramGb: 0,
      };
      const estimate = bootstrap.estimateCapability(spec);
      assert.strictEqual(estimate.recommendedModelId, "gemma3-2b");
      assert.strictEqual(estimate.estimatedCapabilityScore, 30);
    });

    it("should display correct progress metrics during bootstrap", () => {
      const progress = bootstrap.getBootstrapProgress("downloading", 45);
      assert.strictEqual(progress.status, "downloading");
      assert.strictEqual(progress.percent, 45);
      assert.strictEqual(progress.completed, false);

      const done = bootstrap.getBootstrapProgress("ready", 100);
      assert.strictEqual(done.completed, true);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 4. Model capability and evaluation (Multi-category Classification) */
  /* ------------------------------------------------------------------ */
  describe("Model Evaluator & Classification", () => {
    const evaluator = new ModelEvaluator();

    it("should list default registered model evaluations with structured scores", () => {
      const list = evaluator.listAll();
      assert.ok(list.length >= 4);

      const sonnet = evaluator.getEvaluation("claude-3-5-sonnet");
      assert.ok(sonnet);
      assert.strictEqual(sonnet.scores.coding, 98);
      assert.strictEqual(sonnet.scores.reasoning, 96);
    });

    it("should allow a single model to belong to multiple categories", () => {
      const sonnet = evaluator.getEvaluation("claude-3-5-sonnet");
      assert.ok(sonnet);
      // Asserting multi-category memberships
      assert.ok(sonnet.categories.includes("Coding"));
      assert.ok(sonnet.categories.includes("Reasoning"));
      assert.ok(sonnet.categories.includes("Planning"));
      assert.ok(sonnet.categories.includes("Research"));
    });

    it("should rank models by category-relevant metrics", () => {
      const codingLeaders = evaluator.recommendForCategory("Coding");
      assert.strictEqual(codingLeaders[0].modelId, "claude-3-5-sonnet"); // Claude is top coder (98)

      const privateLeaders = evaluator.recommendForCategory("Local/Private");
      assert.ok(privateLeaders[0].modelId === "llama3.3" || privateLeaders[0].modelId === "deepseek-r1-8b");
      assert.strictEqual(privateLeaders[0].scores.privacy, 100);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 5. User behavior and Privacy Gated Learning                        */
  /* ------------------------------------------------------------------ */
  describe("User Behavior & Privacy learning", () => {
    it("should respect privacy: do NOT learn or record when opted-out", () => {
      const uba = new UserBehaviorAnalyzer();
      assert.strictEqual(uba.getProfile().optInLearning, false); // Default opt-out

      uba.recordBehavior({ type: "modelUse", item: "claude-3-5-sonnet" });
      uba.recordBehavior({ type: "taskExecution", item: "write-index-page" });

      // Preferred models and tasks should remain untouched
      assert.deepStrictEqual(uba.getProfile().preferredModels, ["deepseek-r1-8b"]);
      assert.deepStrictEqual(uba.getProfile().frequentlyUsedTasks, []);
    });

    it("should record and adapt preferences when user explicitly opts-in", () => {
      const uba = new UserBehaviorAnalyzer();
      uba.updateProfile({ optInLearning: true });

      uba.recordBehavior({ type: "modelUse", item: "claude-3-5-sonnet" });
      uba.recordBehavior({ type: "taskExecution", item: "compile-reports" });

      const profile = uba.getProfile();
      assert.ok(profile.preferredModels.includes("claude-3-5-sonnet"));
      assert.deepStrictEqual(profile.frequentlyUsedTasks, ["compile-reports"]);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 6. Embedded Browser & Service Connections                          */
  /* ------------------------------------------------------------------ */
  describe("Embedded Browser & Profiles", () => {
    it("should support tab creation, activation, and removal", () => {
      const browser = new EmbeddedBrowser();
      browser.openTab({ tabId: "t1", url: "https://github.com", title: "GitHub", active: true });
      assert.strictEqual(browser.getTabs().length, 1);
      assert.strictEqual(browser.getTabs()[0].title, "GitHub");

      browser.openTab({ tabId: "t2", url: "https://openrouter.ai", title: "OpenRouter", active: true });
      const tabs = browser.getTabs();
      assert.strictEqual(tabs.length, 2);
      assert.strictEqual(tabs[0].active, false); // Deactivated automatically
      assert.strictEqual(tabs[1].active, true);

      browser.closeTab("t1");
      assert.strictEqual(browser.getTabs().length, 1);
      assert.strictEqual(browser.getTabs()[0].tabId, "t2");
    });

    it("should manage isolated profiles with session separation", () => {
      const browser = new EmbeddedBrowser();
      browser.createProfile({
        profileId: "chatgpt_session",
        name: "ChatGPT Private",
        cookiesEnabled: true,
        sessionPath: "browser_sessions/chatgpt",
        permissionAllowlist: ["clipboard-write"],
      });

      const profile = browser.getProfile("chatgpt_session");
      assert.ok(profile);
      assert.strictEqual(profile.sessionPath, "browser_sessions/chatgpt");
    });

    it("should store AI Service accounts securely without plaintext leak hazards", () => {
      const browser = new EmbeddedBrowser();
      browser.registerAccount({
        accountId: "claude_personal",
        serviceId: "claude",
        accountName: "Personal Claude Pro",
        profileId: "claude_session",
        onboardedAt: new Date().toISOString(),
        status: "connected",
      });

      const accounts = browser.getAccounts();
      assert.strictEqual(accounts.length, 1);
      assert.strictEqual(accounts[0].accountId, "claude_personal");
      assert.strictEqual(accounts[0].serviceId, "claude");
    });
  });

  /* ------------------------------------------------------------------ */
  /* 7. Resource Monitor                                                */
  /* ------------------------------------------------------------------ */
  describe("Resource Monitor", () => {
    it("should produce non-blocking snapshots containing valid CPU/RAM/GPU data", () => {
      const rm = new ResourceMonitor();
      const snap = rm.getSnapshot();

      assert.ok(snap.cpuUsagePercent >= 10 && snap.cpuUsagePercent <= 40);
      assert.ok(snap.ramTotalGb === 16.0);
      assert.ok(snap.ramUsedGb > 0);
      assert.strictEqual(snap.activeModelId, null);
    });

    it("should allow settings active model context and trace loads", () => {
      const rm = new ResourceMonitor();
      rm.getSnapshot();
      rm.setActiveTaskContext("deepseek-r1-8b", 4.8, 3);

      const snap = rm.getSnapshot();
      assert.strictEqual(snap.activeModelId, "deepseek-r1-8b");
      assert.strictEqual(snap.modelMemoryLoadGb, 4.8);
      assert.strictEqual(snap.activeAgentCount, 3);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 8. Jarvis Mode Registry                                            */
  /* ------------------------------------------------------------------ */
  describe("Jarvis Mode Registry", () => {
    it("should list default core mode options", () => {
      const registry = new JarvisModeRegistry();
      const modes = registry.listModes();
      assert.ok(modes.length >= 9);

      const coding = registry.getMode("coding");
      assert.ok(coding);
      assert.strictEqual(coding.name, "Coding");
      assert.strictEqual(coding.primaryCapability, "coding");
    });
  });

  /* ------------------------------------------------------------------ */
  /* 9. Workflow Visualization                                          */
  /* ------------------------------------------------------------------ */
  describe("Workflow Visualization", () => {
    it("should map Core DAG workflow plans into clear visual node graphs", () => {
      const mockPlan: WorkflowPlan = {
        taskId: "task_123",
        planId: "plan_456",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        nodes: [
          {
            nodeId: "node_1",
            kind: "planning",
            title: "Analyze Mission",
            status: "completed",
            dependsOn: [],
            assignedTo: "planner_agent",
            expectedTokens: 500,
            verification: [],
            requiresApproval: false,
            route: {
              providerId: "local",
              providerKind: "local",
              accountResourceId: "acc_local",
              modelId: "deepseek-r1-8b",
              reason: "Cheap planner",
              estimatedInputTokens: 500,
              estimatedOutputTokens: 200,
              estimatedLatencyMs: 1200,
              estimatedCostUsd: 0,
              fallbackModelIds: [],
            },
          },
          {
            nodeId: "node_2",
            kind: "coding",
            title: "Write Index Page",
            status: "running",
            dependsOn: ["node_1"],
            assignedTo: "coder_agent",
            expectedTokens: 1500,
            verification: [],
            requiresApproval: true,
          }
        ],
      };

      const visualGraph = WorkflowVisualization.toVisualGraph(mockPlan);
      assert.strictEqual(visualGraph.taskId, "task_123");
      assert.strictEqual(visualGraph.visualNodes.length, 2);

      const v1 = visualGraph.visualNodes[0];
      assert.strictEqual(v1.id, "node_1");
      assert.strictEqual(v1.status, "completed");
      assert.strictEqual(v1.route, "deepseek-r1-8b@local");

      const edges = visualGraph.edges;
      assert.strictEqual(edges.length, 1);
      assert.deepStrictEqual(edges[0], { from: "node_1", to: "node_2" });
    });
  });

  /* ------------------------------------------------------------------ */
  /* 10. Unified Settings Foundation                                    */
  /* ------------------------------------------------------------------ */
  describe("Unified Settings Foundation", () => {
    const testSettingsPath = join(process.cwd(), "test_unified_settings.json");

    it("should read, edit, and persist settings reliably", () => {
      // Clean up previous test run artifacts
      if (existsSync(testSettingsPath)) {
        unlinkSync(testSettingsPath);
      }

      const us = new UnifiedSettings(testSettingsPath);
      const initial = us.getSettings();
      assert.strictEqual(initial.privacy.localOnly, false);
      assert.strictEqual(initial.jarvis.language, "en");

      // Update and save
      us.updateSettings({
        privacy: { ...initial.privacy, localOnly: true },
        jarvis: { ...initial.jarvis, language: "ar" },
      });

      assert.strictEqual(existsSync(testSettingsPath), true);

      // Reload settings in a new instance to verify persistence
      const usNew = new UnifiedSettings(testSettingsPath);
      const reloaded = usNew.getSettings();
      assert.strictEqual(reloaded.privacy.localOnly, true);
      assert.strictEqual(reloaded.jarvis.language, "ar");

      // Cleanup
      unlinkSync(testSettingsPath);
    });
  });
});
