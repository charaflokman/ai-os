/**
 * AI OS Desktop — application service layer.
 *
 * The only Core consumer in the desktop product. Wraps the authoritative
 * AI OS Core (src/core, src/providers) behind view models. Contains no UI,
 * no Electron imports, no secrets. Testable headlessly with node --test.
 */

import { createPhase2SystemWithAccounts, type OAuthAccountSpec } from "../../src/core/system.ts";
import { createPhase1System } from "../../src/core/system.ts";
import { AiAccountManager } from "../../src/core/accountManager.ts";
import { AiConnectionManager } from "../../src/core/connectionManager.ts";
import { runDoctor } from "../../src/core/doctor.ts";
import { LocalModelsManager, LOCAL_MODEL_SUGGESTIONS } from "../../src/core/localModels.ts";
import { MemoryStore } from "../../src/core/memory.ts";
import { LearningLayer } from "../../src/core/learning.ts";
import { ModeManager } from "../../src/core/jarvisMode.ts";
import { RecommendationEngine } from "../../src/core/recommendation.ts";
import { createDefaultSkillRegistry, createDefaultToolRegistry } from "../../src/core/skill.ts";
import { HuggingFaceDiscovery } from "../../src/providers/huggingfaceProvider.ts";
import { join } from "node:path";
import { ProviderCredentialStore, SETUP_CLOUD_PROVIDERS, setupFactFor, SETUP_LOCAL_RUNTIMES } from "../../src/core/providerCredentials.ts";
import { SetupStateStore } from "../../src/core/setupState.ts";
import { deriveTaskStatus, statusReport, STATUS_JSON_MAX_TASKS } from "../../src/core/ops.ts";
import { listTaskDirs } from "../../src/core/workspace.ts";
import { redactSecrets } from "../../src/core/tracing.ts";
import { GeminiOAuthProvider } from "../../src/providers/gemini/geminiOAuthProvider.ts";
import { OpenRouterProvider } from "../../src/providers/openrouter/openrouterProvider.ts";
import { createGeminiProvider } from "../../src/providers/gemini/geminiFactory.ts";
import { createAnthropicProvider } from "../../src/providers/anthropic/anthropicFactory.ts";
import { createOpenAIProvider } from "../../src/providers/openai/openaiFactory.ts";
import { createOpenRouterProvider } from "../../src/providers/openrouter/openrouterFactory.ts";
import { createCompatProvider } from "../../src/providers/compat/compatProvider.ts";
import type { ProviderAdapter } from "../../src/providers/types.ts";
import {
  AppError,
  classifyError,
  type AccountEnableView,
  type AccountsView,
  type AgentProbeView,
  type AgentsMonitorView,
  type AppInfoView,
  type AuditView,
  type CapabilitiesView,
  type CreateTaskView,
  type DoctorView,
  type FailuresView,
  type MemoryView,
  type ModelView,
  type ProviderView,
  type QuotaView,
  type StartTaskView,
  type SystemStatusView,
  type TaskDetailView,
  type TaskSummaryView,
  type TracesView,
  type LocalModelView,
  type LocalRuntimeView,
  type PullSessionView,
  type PullStartView,
  type DeleteLocalModelView,
  type SetupStatusView,
  type SetupConnectionsView,
  type SetupSaveView,
  type AgentView,
  type AgentsView,
  type AgentRegisterInput,
  type WorkflowView,
  type WorkflowsView,
  type WorkflowCreateInput,
  type WorkflowCreateView,
  type WorkflowExecuteView,
  type TaskEventView,
  type TaskEventsView,
  type TaskStatsView,
  type JarvisModeView,
  type RecommendationView,
  type MemoryViewEntry,
  type LearningViewEntry,
  type HfModelView,
} from "../ipc/contracts.ts";

const APP_NAME = "AI OS Desktop";
const TRACE_TAIL = 60;

/* ------------------------------------------------------------------ */
/* Agent System view mappers (pure; never include secret material)     */
/* ------------------------------------------------------------------ */

function toAgentView(agent: {
  id: string;
  name: string;
  description: string;
  role: string;
  model: string;
  skills: string[];
  tools: string[];
  permissions: string[];
  contextWindow: number;
  maxTokens: number;
  temperature: number;
  systemPrompt: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}): AgentView {
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    role: agent.role as AgentView["role"],
    model: agent.model,
    skills: [...agent.skills],
    tools: [...agent.tools],
    permissions: [...agent.permissions],
    contextWindow: agent.contextWindow,
    maxTokens: agent.maxTokens,
    temperature: agent.temperature,
    systemPrompt: agent.systemPrompt,
    enabled: agent.enabled,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
  };
}

function toWorkflowView(workflow: {
  workflowId: string;
  name: string;
  description: string;
  status: string;
  steps: Array<{
    stepId: string;
    agentId: string;
    title: string;
    task: string;
    kind: string;
    status: string;
    retries: number;
    maxRetries: number;
    error: string | null;
    dependsOn: string[];
  }>;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}): WorkflowView {
  return {
    workflowId: workflow.workflowId,
    name: workflow.name,
    description: workflow.description,
    status: workflow.status as WorkflowView["status"],
    steps: workflow.steps.map((step) => ({
      stepId: step.stepId,
      agentId: step.agentId,
      title: step.title,
      task: step.task,
      kind: step.kind,
      status: step.status as WorkflowView["steps"][number]["status"],
      retries: step.retries,
      maxRetries: step.maxRetries,
      error: step.error,
      dependencies: [...step.dependsOn],
    })),
    createdAt: workflow.createdAt,
    updatedAt: workflow.updatedAt,
    startedAt: workflow.startedAt,
    finishedAt: workflow.finishedAt,
    error: workflow.error,
  };
}

function toEventView(event: { eventId: string; taskId: string; type: string; message: string; createdAt: string }): TaskEventView {
  return {
    eventId: event.eventId,
    taskId: event.taskId,
    type: event.type as TaskEventView["type"],
    message: event.message,
    createdAt: event.createdAt,
  };
}

/** Pure mapping from a Core quota snapshot (or absence) to the Desktop view.
 * Unknown/absent data maps to nulls with known=false — never fabricated. */
export function quotaView(
  providerId: string,
  quota: { source?: string; rpmRemaining?: number | null; tpmRemaining?: number | null; rpmLimit?: number | null; tpmLimit?: number | null; resetAt?: string | null } | null | undefined
): QuotaView {
  const numericOrNull = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
  return {
    providerId,
    source: typeof quota?.source === "string" && quota.source.length > 0 ? quota.source : "UNKNOWN",
    remainingRequests: numericOrNull(quota?.rpmRemaining),
    remainingTokens: numericOrNull(quota?.tpmRemaining),
    requestsLimit: numericOrNull(quota?.rpmLimit),
    tokensLimit: numericOrNull(quota?.tpmLimit),
    resetAt: typeof quota?.resetAt === "string" && quota.resetAt.length > 0 ? quota.resetAt : null,
    known: Boolean(quota && typeof quota.source === "string" && quota.source.length > 0),
  };
}

/** Live connection probe for one provider (real request through the adapter). */
export type ProviderProbe = (providerId: string, apiKey: string) => Promise<{ status: "ok" | "failed"; message: string }>;

/**
 * Production probe: temporarily bridges the entered key into the environment
 * (the mechanism the adapters read), runs the provider's real health check
 * and restores the previous environment state. Errors are redacted — a key
 * never reaches the returned message.
 */
export async function defaultProviderProbe(providerId: string, apiKey: string): Promise<{ status: "ok" | "failed"; message: string }> {
  const fact = setupFactFor(providerId);
  if (!fact) return { status: "failed", message: "unsupported provider" };
  const previous = process.env[fact.envName];
  process.env[fact.envName] = apiKey;
  let provider: ProviderAdapter;
  try {
    switch (providerId) {
      case "gemini":
        provider = createGeminiProvider("gemini");
        break;
      case "anthropic":
        provider = createAnthropicProvider("anthropic");
        break;
      case "openai":
        provider = createOpenAIProvider("openai");
        break;
      case "openrouter":
        provider = createOpenRouterProvider("openrouter");
        break;
      default:
        provider = createCompatProvider(providerId);
        break;
    }
    const health = await provider.healthCheck(true);
    if (health.status === "AVAILABLE" || health.status === "DEGRADED") {
      return { status: "ok", message: "" };
    }
    return { status: "failed", message: redactSecrets(health.reason ?? health.status) };
  } catch (error) {
    return { status: "failed", message: redactSecrets(error instanceof Error ? error.message : String(error)) };
  } finally {
    if (previous === undefined) delete process.env[fact.envName];
    else process.env[fact.envName] = previous;
  }
}

export class DesktopService {
  readonly root: string;
  readonly phase: "phase1" | "phase2";
  private system: ReturnType<typeof createPhase2System> | null = null;
  private manager: AiAccountManager | null = null;
  private connection: AiConnectionManager | null = null;
  private readonly localModels: LocalModelsManager;
  private readonly credentials: ProviderCredentialStore;
  private readonly setupState: SetupStateStore;
  private readonly probe: ProviderProbe;
  private memoryStore: MemoryStore | null = null;
  private learningLayer: LearningLayer | null = null;
  private modeManager: ModeManager | null = null;
  private recommendationEngine: RecommendationEngine | null = null;
  readonly startedAt = new Date().toISOString();

  constructor(
    root: string,
    phase: "phase1" | "phase2" = "phase2",
    localModels?: LocalModelsManager,
    deps: { credentials?: ProviderCredentialStore; setupState?: SetupStateStore; probe?: ProviderProbe } = {}
  ) {
    this.root = root;
    this.phase = phase;
    this.localModels = localModels ?? new LocalModelsManager();
    this.credentials = deps.credentials ?? new ProviderCredentialStore(root);
    this.setupState = deps.setupState ?? new SetupStateStore(root);
    this.probe = deps.probe ?? defaultProviderProbe;
  }

  /** Build the Core system (same wiring as the CLI's buildSystem("phase2")). */
  async start(): Promise<void> {
    if (this.system) return;
    await this.credentials.init();
    await this.credentials.bridgeToEnv();
    const manager = new AiAccountManager(this.root, {});
    if (this.phase === "phase1") {
      this.manager = manager;
      this.connection = new AiConnectionManager(this.root, manager);
      const system = createPhase1System(this.root);
      this.system = system;

      // Initialize JARVIS Core Subsystems
      const memoryFilePath = join(this.root, "jarvis_memory.json");
      const learningFilePath = join(this.root, "jarvis_learning.json");
      this.memoryStore = new MemoryStore(memoryFilePath);
      this.learningLayer = new LearningLayer(learningFilePath);
      this.modeManager = new ModeManager();

      await this.memoryStore.load();
      await this.learningLayer.load();

      this.recommendationEngine = new RecommendationEngine({
        modelRegistry: system.modelRegistry,
        providerRegistry: system.providerRegistry,
        accountRegistry: system.accountRegistry,
        policyEngine: system.policyEngine,
        toolRegistry: createDefaultToolRegistry(),
        skillRegistry: createDefaultSkillRegistry(),
        modeManager: this.modeManager,
        learningLayer: this.learningLayer,
      });
      return;
    }
    const connection = new AiConnectionManager(this.root, manager);
    await manager.load();
    await connection.load();
    const extraAccounts = manager.registrations
      .filter((r) => r.envName)
      .map((r) => ({
        providerId: r.providerId,
        accountResourceId: r.accountResourceId,
        accountIdentifier: r.accountIdentifier,
        envName: r.envName!,
        enabled: r.enabled,
        registeredAt: r.registeredAt ?? new Date().toISOString(),
      }));
    const oauthAccounts: OAuthAccountSpec[] = [];
    for (const registration of manager.listRegistrations()) {
      if (registration.credentialKind !== "secret_store") continue;
      const tokenProvider = await connection.tokenProviderFor(registration.accountResourceId);
      if (!tokenProvider) continue;
      oauthAccounts.push({
        providerId: registration.providerId,
        accountResourceId: registration.accountResourceId,
        accountIdentifier: registration.accountIdentifier,
        enabled: registration.enabled,
        registeredAt: registration.registeredAt ?? new Date().toISOString(),
        makeProvider: (account) => {
          if (registration.providerId === "gemini") {
            return new GeminiOAuthProvider(account.providerId, account, tokenProvider, account.availableModels);
          }
          if (registration.providerId === "openrouter") {
            return new OpenRouterProvider(account.providerId, null, account, account.availableModels, fetch, "https://openrouter.ai/api/v1", tokenProvider);
          }
          throw new Error(`unsupported_oauth_provider:${registration.providerId}`);
        },
      });
    }
    const system = createPhase2SystemWithAccounts(this.root, { extraAccounts, oauthAccounts, accountGate: manager.routerGate() });
    manager.applyEnabled(system.accountRegistry);
    this.manager = manager;
    this.connection = connection;
    this.system = system;

    // Initialize JARVIS Core Subsystems
    const memoryFilePath = join(this.root, "jarvis_memory.json");
    const learningFilePath = join(this.root, "jarvis_learning.json");
    this.memoryStore = new MemoryStore(memoryFilePath);
    this.learningLayer = new LearningLayer(learningFilePath);
    this.modeManager = new ModeManager();

    await this.memoryStore.load();
    await this.learningLayer.load();

    this.recommendationEngine = new RecommendationEngine({
      modelRegistry: system.modelRegistry,
      providerRegistry: system.providerRegistry,
      accountRegistry: system.accountRegistry,
      policyEngine: system.policyEngine,
      toolRegistry: createDefaultToolRegistry(),
      skillRegistry: createDefaultSkillRegistry(),
      modeManager: this.modeManager,
      learningLayer: this.learningLayer,
    });
  }

  private requireSystem(): NonNullable<typeof this.system> {
    if (!this.system) throw new AppError("INTERNAL", "system not started");
    return this.system;
  }

  /* -------------------------------------------------------------- */
  /* App / system                                                     */
  /* -------------------------------------------------------------- */

  async getAppInfo(electronVersion = "", nodeVersion = ""): Promise<AppInfoView> {
    let version = "0.1.0";
    try {
      const pkg = JSON.parse(await import("node:fs/promises").then((fs) => fs.readFile(new URL("../../package.json", import.meta.url), "utf8"))) as { version?: string };
      version = pkg.version ?? version;
    } catch {
      /* version stays 0.1.0 */
    }
    return {
      appName: APP_NAME,
      version,
      electron: electronVersion,
      node: nodeVersion,
      root: this.root,
      workspaceRoot: this.root,
      phase: this.phase,
      startedAt: this.startedAt,
    };
  }

  async getSystemStatus(): Promise<SystemStatusView> {
    const system = this.requireSystem();
    const report = await statusReport(this.root, system.providers);
    const warnings: string[] = [];
    if (report.workspace.interrupted > 0) warnings.push(`${report.workspace.interrupted} مهام متقطعة تحتاج مراجعة`);
    if (report.workspace.corrupted > 0) warnings.push(`${report.workspace.corrupted} ملفات حالة تالفة`);
    if (report.workspace.orphanedRecords > 0) warnings.push(`${report.workspace.orphanedRecords} سجلات يتيمة`);
    if (report.workspace.staleTempFiles > 0) warnings.push(`${report.workspace.staleTempFiles} ملفات مؤقتة قديمة`);
    const providers = await this.listProviders();
    const tasks: TaskSummaryView[] = [];
    for (const task of report.tasks) {
      const objective = await this.taskObjective(task.taskId);
      tasks.push({ ...task, objective });
    }
    return {
      schemaVersion: report.schemaVersion,
      generatedAt: report.generatedAt,
      health: report.health,
      workspace: report.workspace as unknown as Record<string, number>,
      tasks,
      providers,
      warnings,
    };
  }

  private async taskObjective(taskId: string): Promise<string> {
    try {
      const system = this.requireSystem();
      const mission = await system.stateStore.loadMission(taskId);
      return mission?.objective ?? "";
    } catch {
      return "";
    }
  }

  /* -------------------------------------------------------------- */
  /* Tasks                                                            */
  /* -------------------------------------------------------------- */

  /** Validate mission input through the Core intake; returns questions when incomplete. */
  async createTask(params: Record<string, unknown>): Promise<CreateTaskView> {
    const system = this.requireSystem();
    const intake = system.intake.createMission(params as never);
    if (!intake.complete || !intake.mission) {
      return { complete: false, questions: intake.questions, mission: null };
    }
    return {
      complete: true,
      questions: [],
      mission: {
        taskId: intake.mission.taskId,
        objective: intake.mission.objective,
        riskLevel: intake.mission.riskLevel,
        qualityTarget: intake.mission.qualityTarget,
        userApprovalPolicy: intake.mission.userApprovalPolicy,
      },
    };
  }

  /** Run a mission through the Core orchestrator (authoritative execution). */
  async startTask(params: Record<string, unknown>): Promise<StartTaskView> {
    const system = this.requireSystem();
    const result = await system.master.executeMission(params as never);
    if (!result.execution) {
      throw new AppError("INVALID_REQUEST", "المهمة لم تكتمل (تحتاج إجابات إضافية)");
    }
    const state = result.execution.state;
    return {
      taskId: state.taskId,
      status: state.status,
      report: result.execution.report ?? null,
    };
  }

  async getTask(taskId: string): Promise<TaskDetailView> {
    const system = this.requireSystem();
    const exists = await system.stateStore.exists(taskId);
    if (!exists) return { taskId, state: null, plan: null, derived: { status: "unknown", operational: "idle", health: "unknown" }, traceTail: [], exists: false, corrupted: false };
    let state: unknown = null;
    let corrupted = false;
    try {
      state = await system.stateStore.loadState(taskId);
    } catch {
      corrupted = true;
    }
    const plan = await system.stateStore.loadPlan(taskId).catch(() => null);
    const derived = state
      ? deriveTaskStatus(state as never)
      : { status: "corrupted", operational: "idle", health: "unknown" };
    const traces = await system.traceStore.read(taskId).catch(() => []);
    const traceTail = traces.slice(-TRACE_TAIL).map((t) => redactSecrets(`[${t.nodeId}] ${t.phase} ${t.modelId ?? ""}`.trim()));
    return { taskId, state, plan, derived: { status: derived.status, operational: derived.operational, health: derived.health }, traceTail, exists: true, corrupted };
  }

  async listTasks(): Promise<TaskSummaryView[]> {
    const system = this.requireSystem();
    const dirs = await listTaskDirs(this.root);
    const summaries: TaskSummaryView[] = [];
    for (const dir of dirs.slice(0, STATUS_JSON_MAX_TASKS)) {
      try {
        const state = await system.stateStore.loadState(dir.name);
        const derived = deriveTaskStatus(state);
        const mission = await system.stateStore.loadMission(dir.name).catch(() => null);
        summaries.push({
          taskId: dir.name,
          status: state.status,
          operational: derived.operational,
          health: derived.health,
          updatedAt: state.updatedAt,
          warnings: 0,
          objective: mission?.objective ?? "",
        });
      } catch {
        summaries.push({ taskId: dir.name, status: "corrupted", operational: "idle", health: "degraded", updatedAt: "", warnings: 1, objective: "" });
      }
    }
    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return summaries;
  }

  /* -------------------------------------------------------------- */
  /* Providers / models / quota                                       */
  /* -------------------------------------------------------------- */

  async listProviders(): Promise<ProviderView[]> {
    const system = this.requireSystem();
    const views: ProviderView[] = [];
    for (const provider of system.providers) {
      const account = provider.getAccount();
      const policy = system.policyEngine.getPolicy(provider.providerId);
      let health: { status: string } = { status: "UNKNOWN" };
      try {
        const h = await provider.healthCheck(false);
        health = { status: h.status };
      } catch {
        health = { status: "UNKNOWN" };
      }
      const quota = account.quota;
      views.push({
        providerId: provider.providerId,
        kind: provider.providerId.startsWith("mock-") ? "mock" : "real",
        enabled: account.enabled,
        authenticationMethod: account.authenticationMethod,
        policyStatus: policy?.policyStatus ?? "UNKNOWN",
        operational: health.status === "AVAILABLE" || health.status === "DEGRADED" ? "available" : health.status === "UNAVAILABLE" ? "unavailable" : "unknown",
        credentialPresent: system.accountRegistry.hasCredential(account.accountResourceId),
        modelCount: provider.listModels().length,
        quota: quota?.source
          ? {
              source: quota.source,
              remainingRequests: typeof quota.rpmRemaining === "number" ? quota.rpmRemaining : null,
              remainingTokens: typeof quota.tpmRemaining === "number" ? quota.tpmRemaining : null,
            }
          : null,
      });
    }
    return views;
  }

  async listModels(): Promise<ModelView[]> {
    const system = this.requireSystem();
    const models = system.modelRegistry.getAll();
    return models.map((model) => ({
      modelId: model.modelId,
      providerId: model.providerId,
      contextWindow: model.contextWindow,
      capabilities: [
        model.capabilities.tool_calling ? "tools" : null,
        model.capabilities.coding ? "coding" : null,
        model.capabilities.reasoning ? "reasoning" : null,
        model.capabilities.research ? "research" : null,
        model.capabilities.vision ? "vision" : null,
        model.capabilities.structured_output ? "structured_output" : null,
        model.capabilities.long_context ? "long_context" : null,
        model.capabilities.streaming ? "streaming" : null,
      ].filter((c): c is string => c !== null),
      qualityScore: (model.metadata.qualityScore as number) ?? 0,
      policyStatus: model.policyStatus ?? "UNKNOWN",
    }));
  }

  async listQuota(): Promise<QuotaView[]> {
    const system = this.requireSystem();
    return system.providers.map((provider) => quotaView(provider.providerId, provider.getAccount().quota));
  }

  /* -------------------------------------------------------------- */
  /* Local models (Phase 3)                                          */
  /* -------------------------------------------------------------- */

  async listLocalModels(): Promise<LocalModelView[]> {
    try {
      return await this.localModels.listInstalledModels();
    } catch (error) {
      throw classifyError(error, "INTERNAL");
    }
  }

  async localModelHealth(): Promise<LocalRuntimeView[]> {
    try {
      return await this.localModels.health();
    } catch (error) {
      throw classifyError(error, "INTERNAL");
    }
  }

  async pullLocalModel(name: string): Promise<PullStartView> {
    try {
      return this.localModels.startPull(name);
    } catch (error) {
      throw classifyError(error, "INTERNAL");
    }
  }

  async pullLocalModelProgress(name: string): Promise<PullSessionView | null> {
    try {
      return this.localModels.pullProgress(name);
    } catch (error) {
      throw classifyError(error, "INTERNAL");
    }
  }

  async deleteLocalModel(name: string): Promise<DeleteLocalModelView> {
    try {
      return await this.localModels.deleteModel(name);
    } catch (error) {
      throw classifyError(error, "INTERNAL");
    }
  }

  /* -------------------------------------------------------------- */
  /* First-run setup (Phase 3)                                       */
  /* -------------------------------------------------------------- */

  async setupStatus(): Promise<SetupStatusView> {
    await this.credentials.init();
    const configured = await this.credentials.configuredProviders();
    const state = await this.setupState.read();
    const providers = SETUP_CLOUD_PROVIDERS.map((fact) => ({
      providerId: fact.providerId,
      envName: fact.envName,
      requiresKey: true,
      configured: configured.includes(fact.providerId),
    }));
    const local = await this.localModels
      .health()
      .then((health) =>
        SETUP_LOCAL_RUNTIMES.map((runtime) => {
          const found = health.find((entry) => entry.runtimeId === runtime.runtimeId);
          return { runtimeId: runtime.runtimeId, requiresKey: false, running: Boolean(found?.running) };
        })
      )
      .catch(() => SETUP_LOCAL_RUNTIMES.map((runtime) => ({ runtimeId: runtime.runtimeId, requiresKey: false, running: false })));
    return { completed: state.completed, storage: this.credentials.backend, providers, local };
  }

  /** Test connections using the existing provider health check (real request). */
  async setupConnections(inputs: Array<{ providerId: string; apiKey: string }>): Promise<SetupConnectionsView> {
    await this.credentials.init();
    const checks: SetupCheckView[] = [];
    for (const input of inputs) {
      const fact = setupFactFor(input.providerId);
      if (!fact) {
        checks.push({ providerId: input.providerId, status: "skipped", message: "unsupported provider" });
        continue;
      }
      const key = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
      if (key.length === 0) {
        checks.push({ providerId: input.providerId, status: "skipped", message: "not configured" });
        continue;
      }
      let result: { status: "ok" | "failed"; message: string };
      try {
        result = await this.probe(input.providerId, key);
      } catch (error) {
        result = { status: "failed", message: redactSecrets(error instanceof Error ? error.message : String(error)) };
      }
      checks.push({ providerId: input.providerId, status: result.status, message: redactSecrets(result.message) });
    }
    return { checks };
  }

  async setupSave(inputs: Array<{ providerId: string; apiKey: string }>, skip = false): Promise<SetupSaveView> {
    await this.credentials.init();
    for (const input of inputs) {
      const fact = setupFactFor(input.providerId);
      if (!fact) {
        throw new AppError("VALIDATION_FAILED", `unsupported provider: ${input.providerId}`);
      }
      const key = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
      if (key.length > 0) {
        await this.credentials.setSecret(input.providerId, key);
        this.credentials.setEnv(input.providerId, key);
      } else {
        await this.credentials.clearProvider(input.providerId);
      }
    }
    const configured = await this.credentials.configuredProviders();
    const storage = this.credentials.backend;
    await this.setupState.markCompleted(configured, storage);
    if (this.system) {
      this.system = null;
      await this.start();
    }
    return {
      completed: true,
      storage,
      providers: SETUP_CLOUD_PROVIDERS.map((fact) => ({
        providerId: fact.providerId,
        envName: fact.envName,
        requiresKey: true,
        configured: configured.includes(fact.providerId),
      })),
    };
  }

  /* -------------------------------------------------------------- */
  /* Accounts / capabilities (Control Center)                         */
  /* -------------------------------------------------------------- */

  /**
   * Credential/account status without secrets: one view per account the Core
   * actually knows (built-in defaults + registered env/OAuth accounts).
   * `credentialPresent` comes from the authoritative registry
   * (accountRegistry.hasCredential); env presence is a boolean only.
   */
  async listAccounts(): Promise<AccountsView> {
    const system = this.requireSystem();
    const views: AccountsView["accounts"] = [];
    const registrations = this.manager ? this.manager.listRegistrations() : [];
    const registeredIds = new Set(registrations.map((r) => r.accountResourceId));
    for (const provider of system.providers) {
      const account = provider.getAccount();
      const registrationsFor = registrations.filter((r) => r.providerId === provider.providerId);
      if (registrationsFor.length === 0) {
        views.push({
          providerId: provider.providerId,
          accountResourceId: account.accountResourceId,
          accountIdentifier: account.accountIdentifier,
          kind: provider.providerId.startsWith("mock-") ? "mock" : account.authenticationMethod === "oauth" ? "oauth" : "env",
          envName: "envName" in account && typeof account.envName === "string" ? account.envName : null,
          authenticationMethod: account.authenticationMethod,
          enabled: account.enabled,
          credentialPresent: system.accountRegistry.hasCredential(account.accountResourceId),
          registeredAt: null,
        });
        continue;
      }
      for (const registration of registrationsFor) {
        views.push({
          providerId: registration.providerId,
          accountResourceId: registration.accountResourceId,
          accountIdentifier: registration.accountIdentifier,
          kind: registration.credentialKind === "secret_store" ? "oauth" : "env",
          envName: registration.envName ?? null,
          authenticationMethod: registration.credentialKind === "secret_store" ? "oauth" : "api_key",
          enabled: registration.enabled,
          credentialPresent: system.accountRegistry.hasCredential(registration.accountResourceId),
          registeredAt: registration.registeredAt ?? null,
        });
      }
      if (registeredIds.has(account.accountResourceId)) continue;
    }
    views.sort((a, b) => a.providerId.localeCompare(b.providerId) || a.accountResourceId.localeCompare(b.accountResourceId));
    return { accounts: views };
  }

  /** Toggle an account through the existing Core mechanism (persisted + registry sync). */
  async setAccountEnabled(accountResourceId: string, enabled: boolean): Promise<AccountEnableView> {
    const system = this.requireSystem();
    if (!this.manager) throw new AppError("INTERNAL", "account manager not available");
    if (!system.accountRegistry.get(accountResourceId)) throw new AppError("NOT_FOUND", `account ${accountResourceId} غير مسجلة`);
    await this.manager.setEnabled(accountResourceId, enabled);
    this.manager.applyEnabled(system.accountRegistry);
    return { accountResourceId, enabled };
  }

  /**
   * Honest capability report for the Command Center: every execution option
   * the UI would like to offer is classified against what the current Core
   * execution path (master.executeMission) actually supports. Options that
   * exist at the executor layer but are NOT plumbed through executeMission
   * are `supported: false` with their Core integration point.
   */
  async getCapabilities(): Promise<CapabilitiesView> {
    return {
      missionOptions: {
        qualityTargets: ["fastest", "balanced", "high_quality", "research_grade", "production_grade"],
        collaborationModes: ["autonomous", "approvals", "continuous", "final_report"],
      },
      execution: {
        streaming: {
          supported: false,
          integrationPoint: "WorkflowExecutor options.preferStreaming (src/core/executor.ts:370) — not plumbed through master.executeMission",
        },
        structuredOutput: {
          supported: false,
          integrationPoint: "WorkflowExecutor options.outputSchema (src/core/executor.ts:410) — not plumbed through master.executeMission",
        },
        tools: {
          supported: false,
          integrationPoint: "WorkflowExecutor options.toolAllowlist (src/core/executor.ts:448) — not plumbed through master.executeMission",
        },
        approvals: {
          supported: false,
          integrationPoint: "ApprovalGate + WorkflowExecutor options.approvals (src/core/executor.ts:168) — gate exists, decisions not exposed by master.executeMission",
        },
        cancellation: {
          supported: false,
          integrationPoint: "provider-level AbortSignal only (src/core/types.ts:320) — no task-level cancellation primitive",
        },
        routingOverride: {
          supported: false,
          integrationPoint: "ModelRouter policy routing (src/core/router.ts) — no per-mission override in master.executeMission",
        },
      },
    };
  }

  /** Structured execution traces for one task (redacted errors; never prompts/secrets). */
  async readTraces(taskId: string, limit: number): Promise<TracesView> {
    const system = this.requireSystem();
    const exists = await system.stateStore.exists(taskId);
    if (!exists) throw new AppError("NOT_FOUND", `task ${taskId} غير موجودة`);
    const traces = await system.traceStore.read(taskId).catch(() => []);
    return {
      taskId,
      traces: traces.slice(-limit).map((trace) => ({
        traceId: trace.traceId,
        taskId: trace.taskId,
        nodeId: trace.nodeId,
        agent: trace.agent,
        model: trace.model ?? null,
        providerId: trace.providerId ?? null,
        runId: trace.runId ?? null,
        fallbackUsed: trace.fallbackUsed ?? null,
        recoveryAttempts: trace.recoveryAttempts ?? null,
        result: trace.result,
        retries: trace.retries ?? 0,
        errors: (trace.errors ?? []).map((error) => redactSecrets(error)),
        toolsUsed: trace.toolsUsed ?? [],
        inputTokens: trace.inputTokens,
        outputTokens: trace.outputTokens,
        latencyMs: trace.latencyMs,
        quota: trace.quota ?? null,
        timestamp: trace.timestamp,
      })),
    };
  }

  /**
   * Live execution monitor: one probe per task node that is genuinely
   * in progress or owned by a running task. Nothing is fabricated: node
   * kind/title/status come from the persisted plan, provider/model from the
   * node's persisted route decision, elapsed time from the in-flight marker.
   */
  async monitorAgents(): Promise<AgentsMonitorView> {
    const system = this.requireSystem();
    const dirs = await listTaskDirs(this.root);
    const agents: AgentProbeView[] = [];
    for (const dir of dirs.slice(0, 20)) {
      const taskId = dir.name;
      let state: Parameters<typeof deriveTaskStatus>[0] | null = null;
      try {
        state = await system.stateStore.loadState(taskId);
      } catch {
        continue;
      }
      if (!state || state.status !== "running") continue;
      const derived = deriveTaskStatus(state);
      const plan = await system.stateStore.loadPlan(taskId).catch(() => null);
      const node = (plan?.nodes ?? []).find((n) => n.nodeId === state.currentNodeId);
      const route = node?.route ?? (state.routeHistory.length > 0 ? state.routeHistory[state.routeHistory.length - 1] : null);
      agents.push({
        taskId,
        nodeId: state.currentNodeId ?? "",
        nodeKind: node?.kind ?? "unknown",
        nodeTitle: node?.title ?? "",
        nodeStatus: node?.status ?? "running",
        taskStatus: state.status,
        taskOperational: derived.operational,
        stage: node?.title ?? state.currentNodeId ?? "",
        startedAt: state.inFlight?.startedAt ?? null,
        elapsedMs: state.inFlight ? Math.max(0, Date.now() - new Date(state.inFlight.startedAt).getTime()) : null,
        providerId: route?.providerId ?? null,
        modelId: route?.modelId ?? null,
        attempt: state.inFlight?.attempt ?? null,
      });
    }
    agents.sort((a, b) => (b.elapsedMs ?? 0) - (a.elapsedMs ?? 0));
    return { agents };
  }

  /* -------------------------------------------------------------- */
  /* Audit / memory / failures                                        */
  /* -------------------------------------------------------------- */

  async readAudit(taskId: string | null, limit: number): Promise<AuditView> {
    const system = this.requireSystem();
    if (taskId) {
      const exists = await system.stateStore.exists(taskId);
      if (!exists) throw new AppError("NOT_FOUND", `task ${taskId} غير موجودة`);
      const result = await system.auditTrail.readRaw(taskId);
      if (result.corrupted) return { taskId, integrity: "UNAVAILABLE", entries: [] };
      const verified = await system.auditTrail.verify(taskId);
      return {
        taskId,
        integrity: verified ? "VALID" : "INVALID",
        entries: result.entries.slice(-limit).map((e) => ({ seq: e.seq, timestamp: e.timestamp, level: e.level, event: e.event, taskId: e.taskId, nodeId: e.nodeId })),
      };
    }
    const dirs = await listTaskDirs(this.root);
    const entries: AuditView["entries"] = [];
    let anyInvalid = false;
    for (const dir of dirs.slice(0, 20)) {
      const result = await system.auditTrail.readRaw(dir.name).catch(() => null);
      if (!result || result.corrupted) continue;
      const verified = await system.auditTrail.verify(dir.name).catch(() => false);
      if (!verified) anyInvalid = true;
      for (const e of result.entries.slice(-Math.ceil(limit / 5))) {
        entries.push({ seq: e.seq, timestamp: e.timestamp, level: e.level, event: e.event, taskId: e.taskId, nodeId: e.nodeId });
      }
    }
    entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    return { taskId: null, integrity: anyInvalid ? "INVALID" : entries.length === 0 ? "UNAVAILABLE" : "VALID", entries: entries.slice(0, limit) };
  }

  async readMemory(taskId: string): Promise<MemoryView> {
    const system = this.requireSystem();
    const exists = await system.stateStore.exists(taskId);
    if (!exists) throw new AppError("NOT_FOUND", `task ${taskId} غير موجودة`);
    if (await system.sessionMemory.isCorrupt(taskId)) return { taskId, integrity: "UNAVAILABLE", digest: null, entries: [] };
    const entries = await system.sessionMemory.read(taskId);
    const digest = await system.sessionMemory.digest(taskId);
    const verified = await system.sessionMemory.verify(taskId);
    return {
      taskId,
      integrity: verified ? "VALID" : "INVALID",
      digest,
      entries: entries.map((e) => ({ id: e.id, taskId: e.taskId, nodeId: e.nodeId, recordedAt: e.recordedAt, content: redactSecrets(e.content) })),
    };
  }

  async listFailures(): Promise<FailuresView> {
    const system = this.requireSystem();
    const records = await system.failureLedger.listAll();
    const corrupted = await Promise.all(
      records.map(async (r) => ({ r, corrupt: await system.failureLedger.isCorrupt(r.taskId) }))
    );
    const anyCorrupt = corrupted.some((c) => c.corrupt);
    return {
      integrity: records.length === 0 ? "UNAVAILABLE" : anyCorrupt ? "INVALID" : "VALID",
      records: records
        .slice(0, 200)
        .map((r) => ({
          recordId: r.recordId,
          taskId: r.taskId,
          nodeId: r.nodeId,
          phase: r.phase,
          code: r.code,
          message: redactSecrets(r.message),
          route: r.route ? `${r.route.modelId}@${r.route.providerId}` : null,
          attempt: r.attempt,
          timestamp: r.timestamp,
        })),
    };
  }

  /* -------------------------------------------------------------- */
  /* Agent System (Phase 3.2)                                        */
  /* -------------------------------------------------------------- */

  /** Registered user-facing agents (persisted, validated, no secrets). */
  async listAgents(): Promise<AgentsView> {
    const system = this.requireSystem();
    await system.agentStore.load();
    return { agents: system.agentStore.list().map(toAgentView) };
  }

  async getAgent(agentId: string): Promise<AgentView> {
    const system = this.requireSystem();
    await system.agentStore.load();
    const agent = system.agentStore.get(agentId);
    if (!agent) throw new AppError("NOT_FOUND", `agent ${agentId} غير موجود`);
    return toAgentView(agent);
  }

  async registerAgent(input: AgentRegisterInput): Promise<AgentView> {
    const system = this.requireSystem();
    const agent = await system.agentStore.register(input as never);
    return toAgentView(agent);
  }

  async updateAgent(agentId: string, patch: Record<string, unknown>): Promise<AgentView> {
    const system = this.requireSystem();
    const { agentId: _ignored, ...fields } = patch;
    void _ignored;
    const agent = await system.agentStore.update(agentId, fields as never);
    return toAgentView(agent);
  }

  async deleteAgent(agentId: string): Promise<{ deleted: boolean }> {
    const system = this.requireSystem();
    const deleted = await system.agentStore.delete(agentId);
    return { deleted };
  }

  async listWorkflows(): Promise<WorkflowsView> {
    const system = this.requireSystem();
    return { workflows: system.agentOrchestrator.listWorkflows().map(toWorkflowView) };
  }

  async getWorkflow(workflowId: string): Promise<WorkflowView> {
    const system = this.requireSystem();
    const workflow = system.agentOrchestrator.getWorkflow(workflowId);
    if (!workflow) throw new AppError("NOT_FOUND", `workflow ${workflowId} غير موجودة`);
    return toWorkflowView(workflow);
  }

  /** Create a workflow in the orchestrator (DAG validated, never executed). */
  async createWorkflow(input: WorkflowCreateInput): Promise<WorkflowCreateView> {
    const system = this.requireSystem();
    const workflow = system.agentOrchestrator.createWorkflow(input as never);
    return { workflow: toWorkflowView(workflow) };
  }

  /** Execute through the real Core executor (honest, never simulated). */
  async executeWorkflow(workflowId: string): Promise<WorkflowExecuteView> {
    const system = this.requireSystem();
    const workflow = await system.agentOrchestrator.executeWorkflow(workflowId);
    return { workflow: toWorkflowView(workflow) };
  }

  async cancelWorkflow(workflowId: string): Promise<WorkflowExecuteView> {
    const system = this.requireSystem();
    const workflow = await system.agentOrchestrator.cancelWorkflow(workflowId);
    return { workflow: toWorkflowView(workflow) };
  }

  /** Task/workflow event stream from the TaskObserver (all events when taskId is null). */
  async taskEvents(taskId: string | null): Promise<TaskEventsView> {
    const system = this.requireSystem();
    return { events: system.taskObserver.getEvents(taskId ?? undefined).map(toEventView) };
  }

  async taskStats(): Promise<TaskStatsView> {
    const system = this.requireSystem();
    return system.taskObserver.getStats();
  }

  /* -------------------------------------------------------------- */
  /* Doctor                                                           */
  /* -------------------------------------------------------------- */

  async runDoctor(strict: boolean): Promise<DoctorView[]> {
    const checks = await runDoctor(this.root, { strict });
    return checks.map((check) => ({
      name: check.name,
      ok: check.ok,
      result: check.ok ? "PASS" : "FAIL" as "PASS" | "FAIL",
      message: redactSecrets(check.message),
    }));
  }

  /* -------------------------------------------------------------- */
  /* JARVIS API handlers                                              */
  /* -------------------------------------------------------------- */

  async getJarvisMode(): Promise<JarvisModeView> {
    const manager = this.modeManager;
    if (!manager) throw new AppError("INTERNAL", "JARVIS ModeManager not initialized");
    const active = manager.getActiveMode();
    return {
      id: active.id,
      name: active.name,
      description: active.description,
      preferredAgents: active.preferredAgents,
      preferredSkills: active.preferredSkills,
      preferredTools: active.preferredTools,
      preferredWorkflows: active.preferredWorkflows,
      permissions: active.permissions,
      isActive: true,
    };
  }

  async switchJarvisMode(modeId: string): Promise<JarvisModeView> {
    const manager = this.modeManager;
    if (!manager) throw new AppError("INTERNAL", "JARVIS ModeManager not initialized");
    manager.switchMode(modeId);
    return this.getJarvisMode();
  }

  async listJarvisModes(): Promise<JarvisModeView[]> {
    const manager = this.modeManager;
    if (!manager) throw new AppError("INTERNAL", "JARVIS ModeManager not initialized");
    const active = manager.getActiveMode();
    return manager.listModes().map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      preferredAgents: m.preferredAgents,
      preferredSkills: m.preferredSkills,
      preferredTools: m.preferredTools,
      preferredWorkflows: m.preferredWorkflows,
      permissions: m.permissions,
      isActive: m.id === active.id,
    }));
  }

  async getJarvisRecommendations(params: Record<string, any>): Promise<RecommendationView[]> {
    const engine = this.recommendationEngine;
    if (!engine) throw new AppError("INTERNAL", "JARVIS RecommendationEngine not initialized");
    const recs = engine.recommend(params as any);
    return recs.map((r) => ({
      id: r.id,
      entityId: r.entityId,
      entityKind: r.entityKind,
      text: r.text,
      explanations: r.explanations,
      score: r.score,
    }));
  }

  async listJarvisMemories(): Promise<MemoryViewEntry[]> {
    const store = this.memoryStore;
    if (!store) throw new AppError("INTERNAL", "JARVIS MemoryStore not initialized");
    return store.listAll().map((m) => ({
      id: m.id,
      type: m.type,
      content: m.content,
      source: m.source,
      confidence: m.confidence,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      importance: m.importance,
      tags: m.tags,
      scope: m.scope,
    }));
  }

  async addJarvisMemory(params: Record<string, any>): Promise<MemoryViewEntry> {
    const store = this.memoryStore;
    if (!store) throw new AppError("INTERNAL", "JARVIS MemoryStore not initialized");
    const created = await store.createEntry(params as any);
    return {
      id: created.id,
      type: created.type,
      content: created.content,
      source: created.source,
      confidence: created.confidence,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
      importance: created.importance,
      tags: created.tags,
      scope: created.scope,
    };
  }

  async deleteJarvisMemory(id: string): Promise<{ deleted: boolean }> {
    const store = this.memoryStore;
    if (!store) throw new AppError("INTERNAL", "JARVIS MemoryStore not initialized");
    const deleted = await store.deleteEntry(id);
    return { deleted };
  }

  async listJarvisLearnings(): Promise<LearningViewEntry[]> {
    const layer = this.learningLayer;
    if (!layer) throw new AppError("INTERNAL", "JARVIS LearningLayer not initialized");
    const feedbackEntries: LearningViewEntry[] = layer.listFeedbacks().map((f) => ({
      type: "feedback" as const,
      entityId: f.entityId,
      entityKind: f.entityKind,
      text: `Recommendation ${f.action} for ${f.entityKind} "${f.entityId}"${f.correctionText ? ` (Correction: "${f.correctionText}")` : ""}`,
      timestamp: f.timestamp,
    }));
    const signalEntries: LearningViewEntry[] = layer.listSignals().map((s) => ({
      type: "signal" as const,
      entityId: s.entityId,
      entityKind: s.entityKind,
      text: `${s.entityKind} "${s.entityId}" finished with status ${s.success ? "SUCCESS" : "FAILED"}${s.durationMs !== undefined ? ` in ${s.durationMs}ms` : ""}`,
      timestamp: s.timestamp,
    }));
    const routingEntries: LearningViewEntry[] = layer.listRoutingPreferences().map((r) => ({
      type: "routing" as const,
      entityId: r.preferredModelId,
      entityKind: "model",
      text: `Preferred model "${r.preferredModelId}" on "${r.preferredProviderId}" for task type "${r.taskType}" finished with status ${r.success ? "SUCCESS" : "FAILED"}`,
      timestamp: r.timestamp,
    }));
    return [...feedbackEntries, ...signalEntries, ...routingEntries].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }

  async discoverHfModels(query: string): Promise<HfModelView[]> {
    const hfToken = process.env.HF_TOKEN ?? null;
    const discovery = new HuggingFaceDiscovery(hfToken);
    const discovered = await discovery.discoverModels(query);
    return discovered.map((m) => ({
      modelId: m.modelId,
      displayName: m.displayName,
      inferenceProvider: m.inferenceProvider,
      capabilities: m.capabilities,
      contextWindow: m.contextWindow,
      inputCostPerMillion: m.inputCostPerMillion,
      outputCostPerMillion: m.outputCostPerMillion,
      available: m.available,
    }));
  }

  /** Wrap any operation with structured error classification + redaction. */
  static safe<T>(fn: () => Promise<T>): Promise<T> {
    return fn().catch((error: unknown) => {
      throw classifyError(error);
    });
  }
}

export function isClassifiedError(error: unknown): error is AppError {
  return error instanceof AppError;
}
