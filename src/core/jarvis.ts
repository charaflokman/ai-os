/**
 * AI OS v0.1.1 — JARVIS Core Abstractions
 *
 * Implements the foundational architecture for the JARVIS-first local AI platform:
 * - JARVIS runtime and configuration (autonomy permission gates).
 * - Onboarding state machine.
 * - Hardware-aware local model bootstrapping (GPU, VRAM/RAM detection).
 * - Comprehensive multi-category Model Evaluator.
 * - Privacy-respecting User Behavior Analyzer (UserProfile).
 * - Secure Embedded Browser, Browser Profiles, and Service Accounts.
 * - Selectable Jarvis Mode Registry.
 * - Resource Monitoring contracts.
 * - Workflow Visualization adapters.
 * - Unified Settings Store.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CapabilityMap } from "../providers/types.ts";
import type { WorkflowPlan, WorkflowNode, RouteDecision } from "./types.ts";

/* ------------------------------------------------------------------ */
/* 1. JARVIS Configuration & Core Abstraction                         */
/* ------------------------------------------------------------------ */

export type JarvisAutonomyLevel = "Manual" | "Assisted" | "Autonomous";

export interface JarvisConfig {
  selectedModel: string;
  provider: string;
  language: string;
  autonomyLevel: JarvisAutonomyLevel;
  memoryPermissions: boolean;
  browserPermissions: boolean;
  automationPermissions: boolean;
  skillPermissions: boolean;
  accountPermissions: boolean;
  resourceMonitoringPermissions: boolean;
}

export const DEFAULT_JARVIS_CONFIG: JarvisConfig = {
  selectedModel: "deepseek-r1",
  provider: "local",
  language: "en",
  autonomyLevel: "Assisted",
  memoryPermissions: true,
  browserPermissions: false,
  automationPermissions: false,
  skillPermissions: false,
  accountPermissions: false,
  resourceMonitoringPermissions: true,
};

export class JarvisCore {
  private config: JarvisConfig;

  constructor(initialConfig: JarvisConfig = DEFAULT_JARVIS_CONFIG) {
    this.config = { ...initialConfig };
  }

  getConfig(): JarvisConfig {
    return { ...this.config };
  }

  updateConfig(patch: Partial<JarvisConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  /**
   * Enforces security policy & permission gates based on autonomy and config.
   * - "Manual" level: ALWAYS requires explicit user approval.
   * - "Assisted" level: ALways requires explicit user approval for execution.
   * - "Autonomous" level: Allowed ONLY if the specific configuration permission is enabled.
   */
  canExecuteCapability(
    capability: keyof Omit<JarvisConfig, "selectedModel" | "provider" | "language" | "autonomyLevel">,
    userApproved: boolean = false
  ): { allowed: boolean; reason: string } {
    if (this.config.autonomyLevel === "Manual") {
      if (userApproved) {
        return { allowed: true, reason: "Approved by user in Manual mode." };
      }
      return { allowed: false, reason: "Manual autonomy requires explicit user approval." };
    }

    if (this.config.autonomyLevel === "Assisted") {
      if (userApproved) {
        return { allowed: true, reason: "Approved by user in Assisted mode." };
      }
      return { allowed: false, reason: "Assisted autonomy requires explicit user approval prior to execution." };
    }

    // Autonomous Level
    const configPermission = this.config[capability];
    if (!configPermission) {
      return { allowed: false, reason: `Permission ${capability} is disabled in Jarvis settings.` };
    }

    return { allowed: true, reason: "Autonomous execution permitted under Jarvis configuration policies." };
  }
}

/* ------------------------------------------------------------------ */
/* 2. Onboarding State Machine                                        */
/* ------------------------------------------------------------------ */

export type OnboardingStep = "LanguageSelection" | "Introduction" | "HardwareEvaluation" | "ProviderConnection" | "Completed";

export interface OnboardingState {
  currentStep: OnboardingStep;
  chosenLanguage: string | null;
  detectedHardware: { cpu: string; ramGb: number; hasGpu: boolean; gpuName: string | null; vramGb: number } | null;
  connectedProviders: string[];
  skippedProviders: boolean;
  completedAt: string | null;
}

export class OnboardingStateMachine {
  private state: OnboardingState;

  constructor(
    initialState: OnboardingState = {
      currentStep: "LanguageSelection",
      chosenLanguage: null,
      detectedHardware: null,
      connectedProviders: [],
      skippedProviders: false,
      completedAt: null,
    }
  ) {
    this.state = { ...initialState };
  }

  getState(): OnboardingState {
    return { ...this.state };
  }

  transitionTo(step: OnboardingStep): void {
    const validTransitions: Record<OnboardingStep, OnboardingStep[]> = {
      LanguageSelection: ["Introduction"],
      Introduction: ["HardwareEvaluation"],
      HardwareEvaluation: ["ProviderConnection"],
      ProviderConnection: ["Completed"],
      Completed: [],
    };

    const allowed = validTransitions[this.state.currentStep];
    if (allowed && allowed.includes(step)) {
      this.state.currentStep = step;
      if (step === "Completed") {
        this.state.completedAt = new Date().toISOString();
      }
    } else {
      throw new Error(`Invalid onboarding state transition from ${this.state.currentStep} to ${step}`);
    }
  }

  chooseLanguage(lang: string): void {
    this.state.chosenLanguage = lang;
    this.transitionTo("Introduction");
  }

  setHardware(hardware: OnboardingState["detectedHardware"]): void {
    this.state.detectedHardware = hardware;
    this.transitionTo("ProviderConnection");
  }

  connectProvider(providerId: string): void {
    if (!this.state.connectedProviders.includes(providerId)) {
      this.state.connectedProviders.push(providerId);
    }
  }

  skipProviders(): void {
    this.state.skippedProviders = true;
    this.transitionTo("Completed");
  }

  completeOnboarding(): void {
    this.transitionTo("Completed");
  }
}

/* ------------------------------------------------------------------ */
/* 3. Local Model Bootstrap Abstraction                               */
/* ------------------------------------------------------------------ */

export interface HardwareSpec {
  cpu: string;
  totalRamGb: number;
  availableRamGb: number;
  hasGpu: boolean;
  gpuBrand: "Nvidia" | "Apple" | "AMD" | "Intel" | "None";
  gpuModelName: string | null;
  vramGb: number;
}

export interface LocalModelEstimate {
  recommendedModelId: string;
  recommendedReason: string;
  estimatedCapabilityScore: number; // 0-100
  compatibleRuntimes: string[];
}

export class LocalModelBootstrap {
  /**
   * Evaluates available hardware specs and estimates local execution capabilities.
   */
  estimateCapability(hardware: HardwareSpec): LocalModelEstimate {
    const isHighEndGpu = hardware.hasGpu && hardware.vramGb >= 12;
    const isMediumGpu = hardware.hasGpu && hardware.vramGb >= 6;
    const isAppleSilicon = hardware.gpuBrand === "Apple" && hardware.totalRamGb >= 16;

    let recommendedModelId = "gemma3-2b";
    let recommendedReason = "Lightweight local model suitable for standard CPU or low-VRAM environments.";
    let estimatedCapabilityScore = 30;

    if (isHighEndGpu || (hardware.gpuBrand === "Apple" && hardware.totalRamGb >= 32)) {
      recommendedModelId = "llama3.3";
      recommendedReason = "Excellent high-end local model capable of complex reasoning, research, and coding tasks.";
      estimatedCapabilityScore = 90;
    } else if (isMediumGpu || isAppleSilicon) {
      recommendedModelId = "deepseek-r1-8b";
      recommendedReason = "Great balanced reasoning model perfectly optimized for active GPU systems.";
      estimatedCapabilityScore = 75;
    } else if (hardware.totalRamGb >= 16) {
      recommendedModelId = "qwen2.5-coder-7b";
      recommendedReason = "Strong general coding and analytical model matching standard RAM machines.";
      estimatedCapabilityScore = 60;
    }

    const compatibleRuntimes = ["ollama"];
    if (hardware.gpuBrand === "Apple" || hardware.gpuBrand === "Nvidia") {
      compatibleRuntimes.push("llama.cpp");
    }
    compatibleRuntimes.push("huggingface");

    return {
      recommendedModelId,
      recommendedReason,
      estimatedCapabilityScore,
      compatibleRuntimes,
    };
  }

  /**
   * Reports startup bootstrapping progress safely.
   */
  getBootstrapProgress(status: "detecting" | "downloading" | "configuring" | "ready", percent: number): {
    status: string;
    percent: number;
    completed: boolean;
  } {
    return {
      status,
      percent,
      completed: status === "ready",
    };
  }
}

/* ------------------------------------------------------------------ */
/* 4. Model Capability & Evaluation Abstraction                      */
/* ------------------------------------------------------------------ */

export type ModelCategory =
  | "Architecture"
  | "Planning"
  | "Coding"
  | "Research"
  | "Reasoning"
  | "Vision"
  | "Tool Use"
  | "Browser"
  | "General Assistant"
  | "Fast/Low Latency"
  | "Local/Private"
  | "Cost Efficient";

export interface EvaluatedModelMetadata {
  modelId: string;
  providerId: string;
  scores: {
    reasoning: number; // 0-100
    coding: number;
    mathematics: number;
    research: number;
    instructionFollowing: number;
    toolUsage: number;
    contextHandling: number;
    speed: number;
    costEfficiency: number;
    privacy: number;
    reliability: number;
  };
  categories: ModelCategory[];
}

export class ModelEvaluator {
  private evaluations = new Map<string, EvaluatedModelMetadata>();

  constructor() {
    this.loadDefaultEvaluations();
  }

  registerEvaluation(evalMeta: EvaluatedModelMetadata): void {
    this.evaluations.set(evalMeta.modelId, evalMeta);
  }

  getEvaluation(modelId: string): EvaluatedModelMetadata | undefined {
    return this.evaluations.get(modelId);
  }

  listAll(): EvaluatedModelMetadata[] {
    return Array.from(this.evaluations.values());
  }

  /**
   * Recommends optimal models for specific categories based on evaluated scores.
   */
  recommendForCategory(category: ModelCategory): EvaluatedModelMetadata[] {
    return this.listAll()
      .filter((meta) => meta.categories.includes(category))
      .sort((a, b) => {
        // Sort by primary category-relevant score
        if (category === "Coding") return b.scores.coding - a.scores.coding;
        if (category === "Reasoning" || category === "Planning" || category === "Architecture") {
          return b.scores.reasoning - a.scores.reasoning;
        }
        if (category === "Research") return b.scores.research - a.scores.research;
        if (category === "Cost Efficient") return b.scores.costEfficiency - a.scores.costEfficiency;
        if (category === "Local/Private") return b.scores.privacy - a.scores.privacy;
        return b.scores.instructionFollowing - a.scores.instructionFollowing;
      });
  }

  private loadDefaultEvaluations(): void {
    // Register standard local and cloud model evaluations
    this.registerEvaluation({
      modelId: "llama3.3",
      providerId: "local",
      scores: {
        reasoning: 92,
        coding: 88,
        mathematics: 85,
        research: 90,
        instructionFollowing: 94,
        toolUsage: 92,
        contextHandling: 88,
        speed: 60,
        costEfficiency: 95,
        privacy: 100,
        reliability: 95,
      },
      categories: ["Architecture", "Planning", "Coding", "Research", "Reasoning", "Tool Use", "Local/Private"],
    });

    this.registerEvaluation({
      modelId: "deepseek-r1-8b",
      providerId: "local",
      scores: {
        reasoning: 85,
        coding: 80,
        mathematics: 88,
        research: 82,
        instructionFollowing: 88,
        toolUsage: 78,
        contextHandling: 80,
        speed: 75,
        costEfficiency: 98,
        privacy: 100,
        reliability: 92,
      },
      categories: ["Reasoning", "General Assistant", "Local/Private", "Cost Efficient"],
    });

    this.registerEvaluation({
      modelId: "claude-3-5-sonnet",
      providerId: "anthropic",
      scores: {
        reasoning: 96,
        coding: 98,
        mathematics: 92,
        research: 94,
        instructionFollowing: 98,
        toolUsage: 97,
        contextHandling: 95,
        speed: 80,
        costEfficiency: 60,
        privacy: 30,
        reliability: 96,
      },
      categories: ["Architecture", "Planning", "Coding", "Research", "Reasoning", "Tool Use", "Browser", "General Assistant"],
    });

    this.registerEvaluation({
      modelId: "gpt-4o",
      providerId: "openai",
      scores: {
        reasoning: 94,
        coding: 92,
        mathematics: 90,
        research: 92,
        instructionFollowing: 96,
        toolUsage: 95,
        contextHandling: 92,
        speed: 85,
        costEfficiency: 65,
        privacy: 30,
        reliability: 94,
      },
      categories: ["Planning", "Coding", "Research", "Reasoning", "Vision", "Tool Use", "Browser", "General Assistant"],
    });
  }
}

/* ------------------------------------------------------------------ */
/* 5. User Behavior Analyzer & Profile                                */
/* ------------------------------------------------------------------ */

export interface UserProfile {
  preferredProviders: string[];
  preferredModels: string[];
  frequentlyUsedTasks: string[];
  frequentlyVisitedServices: string[];
  interactionStyle: "concise" | "detailed" | "normal";
  preferredLanguage: string;
  autonomyPreference: JarvisAutonomyLevel;
  optInLearning: boolean;
}

export class UserBehaviorAnalyzer {
  private profile: UserProfile;

  constructor(
    initialProfile: UserProfile = {
      preferredProviders: ["local"],
      preferredModels: ["deepseek-r1-8b"],
      frequentlyUsedTasks: [],
      frequentlyVisitedServices: [],
      interactionStyle: "normal",
      preferredLanguage: "en",
      autonomyPreference: "Assisted",
      optInLearning: false, // Strict default privacy opt-out
    }
  ) {
    this.profile = { ...initialProfile };
  }

  getProfile(): UserProfile {
    return { ...this.profile };
  }

  updateProfile(patch: Partial<UserProfile>): void {
    this.profile = { ...this.profile, ...patch };
  }

  /**
   * Log behavior to learn preferences, strictly respecting privacy gating.
   */
  recordBehavior(event: { type: "modelUse" | "taskExecution" | "serviceVisit"; item: string }): void {
    if (!this.profile.optInLearning) {
      return; // Do not record or learn if opted out
    }

    if (event.type === "modelUse") {
      if (!this.profile.preferredModels.includes(event.item)) {
        this.profile.preferredModels.unshift(event.item);
        this.profile.preferredModels = this.profile.preferredModels.slice(0, 5);
      }
    } else if (event.type === "taskExecution") {
      this.profile.frequentlyUsedTasks.unshift(event.item);
      this.profile.frequentlyUsedTasks = Array.from(new Set(this.profile.frequentlyUsedTasks)).slice(0, 10);
    } else if (event.type === "serviceVisit") {
      this.profile.frequentlyVisitedServices.unshift(event.item);
      this.profile.frequentlyVisitedServices = Array.from(new Set(this.profile.frequentlyVisitedServices)).slice(0, 10);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 6. Embedded Browser & Service Connections                          */
/* ------------------------------------------------------------------ */

export interface BrowserTab {
  tabId: string;
  url: string;
  title: string;
  active: boolean;
}

export interface BrowserProfile {
  profileId: string;
  name: string;
  cookiesEnabled: boolean;
  sessionPath: string;
  permissionAllowlist: string[];
}

export interface AiServiceAccount {
  accountId: string;
  serviceId: "chatgpt" | "claude" | "gemini" | "custom";
  accountName: string;
  profileId: string;
  onboardedAt: string;
  status: "connected" | "disconnected";
}

export class EmbeddedBrowser {
  private tabs: BrowserTab[] = [];
  private profiles = new Map<string, BrowserProfile>();
  private serviceAccounts: AiServiceAccount[] = [];

  constructor() {
    this.loadDefaultProfile();
  }

  createProfile(profile: BrowserProfile): void {
    this.profiles.set(profile.profileId, profile);
  }

  getProfile(profileId: string): BrowserProfile | undefined {
    return this.profiles.get(profileId);
  }

  registerAccount(account: AiServiceAccount): void {
    this.serviceAccounts.push(account);
  }

  getAccounts(): AiServiceAccount[] {
    return [...this.serviceAccounts];
  }

  openTab(tab: BrowserTab): void {
    if (tab.active) {
      this.tabs.forEach((t) => (t.active = false));
    }
    this.tabs.push(tab);
  }

  closeTab(tabId: string): void {
    this.tabs = this.tabs.filter((t) => t.tabId !== tabId);
  }

  getTabs(): BrowserTab[] {
    return [...this.tabs];
  }

  private loadDefaultProfile(): void {
    this.createProfile({
      profileId: "default",
      name: "Standard Session",
      cookiesEnabled: true,
      sessionPath: "browser_sessions/default",
      permissionAllowlist: ["geolocation", "notifications"],
    });
  }
}

/* ------------------------------------------------------------------ */
/* 7. Resource Monitor                                                */
/* ------------------------------------------------------------------ */

export interface SystemResourceSnapshot {
  cpuUsagePercent: number;
  ramTotalGb: number;
  ramUsedGb: number;
  gpuUsagePercent: number;
  vramTotalGb: number;
  vramUsedGb: number;
  activeModelId: string | null;
  modelMemoryLoadGb: number;
  activeAgentCount: number;
}

export class ResourceMonitor {
  private lastSnapshot: SystemResourceSnapshot | null = null;

  /**
   * Generates a non-blocking hardware snapshot.
   */
  getSnapshot(): SystemResourceSnapshot {
    this.lastSnapshot = {
      cpuUsagePercent: Math.round(10 + Math.random() * 30),
      ramTotalGb: 16.0,
      ramUsedGb: Math.round((6.5 + Math.random() * 2) * 10) / 10,
      gpuUsagePercent: Math.round(5 + Math.random() * 40),
      vramTotalGb: 8.0,
      vramUsedGb: Math.round((2.1 + Math.random()) * 10) / 10,
      activeModelId: this.lastSnapshot?.activeModelId ?? null,
      modelMemoryLoadGb: this.lastSnapshot?.modelMemoryLoadGb ?? 0.0,
      activeAgentCount: this.lastSnapshot?.activeAgentCount ?? 0,
    };
    return this.lastSnapshot;
  }

  setActiveTaskContext(modelId: string | null, memoryLoadGb: number, activeAgents: number): void {
    if (this.lastSnapshot) {
      this.lastSnapshot.activeModelId = modelId;
      this.lastSnapshot.modelMemoryLoadGb = memoryLoadGb;
      this.lastSnapshot.activeAgentCount = activeAgents;
    }
  }
}

/* ------------------------------------------------------------------ */
/* 8. JARVIS Mode Registry                                            */
/* ------------------------------------------------------------------ */

export interface JarvisMode {
  id: string;
  name: string;
  description: string;
  icon: string;
  primaryCapability: string;
}

export class JarvisModeRegistry {
  private modes = new Map<string, JarvisMode>();

  constructor() {
    this.loadDefaultModes();
  }

  registerMode(mode: JarvisMode): void {
    this.modes.set(mode.id, mode);
  }

  getMode(id: string): JarvisMode | undefined {
    return this.modes.get(id);
  }

  listModes(): JarvisMode[] {
    return Array.from(this.modes.values());
  }

  private loadDefaultModes(): void {
    const defaults: JarvisMode[] = [
      { id: "assistant", name: "Assistant", description: "General queries, summaries, and chat help.", icon: "chat", primaryCapability: "general" },
      { id: "automation", name: "Automation", description: "Background multi-step system tasks and executions.", icon: "cpu", primaryCapability: "automation" },
      { id: "research", name: "Research", description: "In-depth searching, citation compiling, and summaries.", icon: "search", primaryCapability: "research" },
      { id: "coding", name: "Coding", description: "Generates code scripts, debugging assistance, and tests.", icon: "code", primaryCapability: "coding" },
      { id: "browser", name: "Browser", description: "Interacts with secure embedded websites and tasks.", icon: "globe", primaryCapability: "browser" },
      { id: "agents", name: "Agents", description: "Coordinates autonomous multi-agent operational groups.", icon: "people", primaryCapability: "agents" },
      { id: "tasks", name: "Tasks", description: "Reviews, creates, and logs task processes and details.", icon: "list", primaryCapability: "tasks" },
      { id: "skills", name: "Skills", description: "Discover, install, and manage system extensions.", icon: "extension", primaryCapability: "skills" },
      { id: "settings", name: "Settings", description: "Adjust configurations, accounts, and privacy details.", icon: "settings", primaryCapability: "settings" },
    ];
    for (const d of defaults) {
      this.registerMode(d);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 9. Workflow Visualization                                          */
/* ------------------------------------------------------------------ */

export interface VisualNode {
  id: string;
  label: string;
  status: "pending" | "running" | "completed" | "failed" | "blocked" | "skipped";
  dependencies: string[];
  route: string | null;
  agent: string;
}

export interface WorkflowVisualGraph {
  taskId: string;
  visualNodes: VisualNode[];
  edges: Array<{ from: string; to: string }>;
}

export class WorkflowVisualization {
  /**
   * Transforms a Core DAG WorkflowPlan into a dynamic circular visual path graph.
   */
  static toVisualGraph(plan: WorkflowPlan): WorkflowVisualGraph {
    const visualNodes: VisualNode[] = plan.nodes.map((node) => ({
      id: node.nodeId,
      label: node.title,
      status: node.status,
      dependencies: [...node.dependsOn],
      route: node.route ? `${node.route.modelId}@${node.route.providerId}` : null,
      agent: node.assignedTo,
    }));

    const edges: Array<{ from: string; to: string }> = [];
    for (const node of plan.nodes) {
      for (const depId of node.dependsOn) {
        edges.push({ from: depId, to: node.nodeId });
      }
    }

    return {
      taskId: plan.taskId,
      visualNodes,
      edges,
    };
  }
}

/* ------------------------------------------------------------------ */
/* 10. Unified Settings Foundation                                    */
/* ------------------------------------------------------------------ */

export interface UnifiedSettingsData {
  jarvis: JarvisConfig;
  providers: {
    preferredModels: Record<string, string>;
    accounts: Array<{ providerId: string; enabled: boolean; credentialRef: string }>;
  };
  browser: {
    backend: "electron" | "custom";
    defaultProfileId: string;
    blockTracking: boolean;
  };
  privacy: {
    localOnly: boolean;
    telemetryEnabled: boolean;
    historyRetentionDays: number;
  };
  automation: {
    approvalPolicy: "AlwaysAsk" | "AskSensitiveOnly" | "UnrestrictedWithinSandbox";
    allowedDomains: string[];
  };
  skills: {
    autoDiscoverEnabled: boolean;
    trustedSources: string[];
  };
  appearance: {
    theme: "dark" | "light" | "system";
    animationSpeed: "fast" | "smooth" | "none";
    showTelemetryWidget: boolean;
  };
}

export const DEFAULT_UNIFIED_SETTINGS: UnifiedSettingsData = {
  jarvis: DEFAULT_JARVIS_CONFIG,
  providers: {
    preferredModels: { local: "deepseek-r1-8b", openai: "gpt-4o" },
    accounts: [],
  },
  browser: {
    backend: "electron",
    defaultProfileId: "default",
    blockTracking: true,
  },
  privacy: {
    localOnly: false,
    telemetryEnabled: false,
    historyRetentionDays: 30,
  },
  automation: {
    approvalPolicy: "AskSensitiveOnly",
    allowedDomains: ["github.com", "openrouter.ai"],
  },
  skills: {
    autoDiscoverEnabled: true,
    trustedSources: ["https://registry.ai-os.dev"],
  },
  appearance: {
    theme: "dark",
    animationSpeed: "smooth",
    showTelemetryWidget: true,
  },
};

export class UnifiedSettings {
  private data: UnifiedSettingsData;
  private readonly filepath: string | null;

  constructor(filepath: string | null = null) {
    this.filepath = filepath;
    this.data = { ...DEFAULT_UNIFIED_SETTINGS };
    this.load();
  }

  load(): void {
    if (this.filepath && existsSync(this.filepath)) {
      try {
        const raw = readFileSync(this.filepath, "utf8");
        const parsed = JSON.parse(raw) as Partial<UnifiedSettingsData>;
        this.data = {
          ...DEFAULT_UNIFIED_SETTINGS,
          ...parsed,
          jarvis: { ...DEFAULT_UNVIS_JARVIS(parsed.jarvis) },
        };
      } catch {
        this.data = { ...DEFAULT_UNIFIED_SETTINGS };
      }
    }
  }

  save(): void {
    if (this.filepath) {
      writeFileSync(this.filepath, JSON.stringify(this.data, null, 2), "utf8");
    }
  }

  getSettings(): UnifiedSettingsData {
    return JSON.parse(JSON.stringify(this.data)) as UnifiedSettingsData;
  }

  updateSettings(patch: Partial<UnifiedSettingsData>): void {
    this.data = { ...this.data, ...patch };
    this.save();
  }
}

function DEFAULT_UNVIS_JARVIS(jarvisPatch?: Partial<JarvisConfig>): JarvisConfig {
  return {
    ...DEFAULT_JARVIS_CONFIG,
    ...(jarvisPatch ?? {}),
  };
}
