import { PolicyEngine } from "./policy.ts";
import { ModelRouter } from "./router.ts";
import { FileStateStore } from "./state.ts";
import { LocalTraceStore } from "./tracing.ts";
import { AuditTrail } from "./audit.ts";
import { SessionMemory } from "./sessionMemory.ts";
import { FailureLedger } from "./failureRecord.ts";
import { DailyMissionIntakeAgent } from "./intake.ts";
import { TaskDifficultyAgent } from "./difficulty.ts";
import { WorkflowOrchestrator } from "./planner.ts";
import { WorkflowExecutor } from "./executor.ts";
import { DEFAULT_WORKSPACE_ROOT } from "./workspace.ts";
import { NaturalWritingAgent } from "./naturalWriting.ts";
import { ExecutiveAgent } from "./executive.ts";
import { MasterAgent } from "./master.ts";
import { AccountRegistry } from "./accountRegistry.ts";
import { ProviderRegistry } from "./providerRegistry.ts";
import { ModelRegistry } from "./modelRegistry.ts";
import { QuotaManager } from "./quotaManager.ts";
import { AgentRegistry, createDefaultAgentRegistry, agentPlanView, UserAgentRegistry } from "./agentRegistry.ts";
import { AgentOrchestrator, makeCoreStepRunner } from "./agentOrchestrator.ts";
import { AgentGraph } from "./agentGraph.ts";
import { TaskObserver } from "./taskObserver.ts";
import { createMockPolicies, createMockProviders } from "../providers/mockCatalog.ts";
import { createGeminiProvider, createGeminiAccount, createGeminiCredentialRef, createGeminiPolicy } from "../providers/gemini/geminiFactory.ts";
import { createAnthropicProvider, createAnthropicAccount, createAnthropicCredentialRef, createAnthropicPolicy } from "../providers/anthropic/anthropicFactory.ts";
import { createOpenAIProvider, createOpenAIAccount, createOpenAICredentialRef, createOpenAIPolicy } from "../providers/openai/openaiFactory.ts";
import { createOpenRouterProvider, createOpenRouterAccount, createOpenRouterCredentialRef, createOpenRouterPolicy } from "../providers/openrouter/openrouterFactory.ts";
import { createOllamaProvider, createOllamaPolicy } from "../providers/local/ollamaFactory.ts";
import { createCompatProvider, createCompatAccount, createCompatCredentialRef, createCompatPolicy, COMPAT_PROVIDERS } from "../providers/compat/compatProvider.ts";
import type { ProviderAdapter } from "../providers/types.ts";
import type { CredentialRef, ProviderPolicy } from "./types.ts";
import { join } from "node:path";

function buildCore(
  providers: ProviderAdapter[],
  policies: ProviderPolicy[],
  root: string,
  integration: { accountRegistry?: AccountRegistry; quotaManager?: QuotaManager; accountGate?: (account: AccountResource) => boolean } = {}
) {
  const policyEngine = new PolicyEngine(policies);
  const router = new ModelRouter(providers, policyEngine, { accountRegistry: integration.accountRegistry, accountGate: integration.accountGate });
  const stateStore = new FileStateStore(root);
  const traceStore = new LocalTraceStore(root);
  // Phase 5 — production reliability composition: every production mission
  // writes a tamper-evident audit trail, bounded verifiable session memory and
  // classified failure records. The components stay optional at the executor
  // level (unit contract unchanged); only the production composition wires them.
  const auditTrail = new AuditTrail(root);
  const sessionMemory = new SessionMemory(root);
  const failureLedger = new FailureLedger(root);
  const intake = new DailyMissionIntakeAgent();
  const difficulty = new TaskDifficultyAgent();
  const orchestrator = new WorkflowOrchestrator();
  const executor = new WorkflowExecutor(providers, router, stateStore, traceStore, integration.accountRegistry, integration.quotaManager, failureLedger, auditTrail, sessionMemory);
  const writer = new NaturalWritingAgent();
  const executive = new ExecutiveAgent(orchestrator, executor);
  const master = new MasterAgent(intake, executive);
  const agents = createDefaultAgentRegistry();

  // Registry is the authority: enable/disable/quota changes propagate to
  // provider instances that support syncAccount so provider-level guards
  // (POLICY_BLOCK) stay consistent with registry state.
  const accountRegistry = integration.accountRegistry;
  if (accountRegistry) {
    for (const provider of providers) {
      if (typeof provider.syncAccount === "function") {
        accountRegistry.subscribe((account) => {
          if (account.providerId === provider.providerId) {
            provider.syncAccount!(account);
          }
        });
      }
    }
  }

  return {
    providers,
    policyEngine,
    router,
    stateStore,
    traceStore,
    auditTrail,
    sessionMemory,
    failureLedger,
    intake,
    difficulty,
    orchestrator,
    executor,
    writer,
    executive,
    master,
    agents,
    agentPlanView,
  };
}

/**
 * Phase 3.2 — the user-facing Agent System layer. Built after the Core so it
 * can compose the real executor (honest execution) and the model registry
 * (model validation). Fully additive: the phase-19 planner catalog (`agents`)
 * stays untouched; `agentStore` / `agentOrchestrator` / `agentGraph` /
 * `taskObserver` are new consumers.
 */
function buildAgentLayer(
  root: string,
  core: ReturnType<typeof buildCore>,
  modelRegistry: ModelRegistry
) {
  const taskObserver = new TaskObserver();
  const agentGraph = new AgentGraph();
  const agentStore = new UserAgentRegistry(join(root, "agents.json"), (modelId) => Boolean(modelRegistry.findById(modelId)));
  const agentOrchestrator = new AgentOrchestrator(makeCoreStepRunner(core.executor), taskObserver);
  return { agentStore, taskObserver, agentGraph, agentOrchestrator };
}

function buildRegistries(providers: ProviderAdapter[], credentialsByAccount: Record<string, CredentialRef> = {}): {
  providerRegistry: ProviderRegistry;
  modelRegistry: ModelRegistry;
  accountRegistry: AccountRegistry;
} {
  const providerRegistry = new ProviderRegistry();
  for (const provider of providers) {
    providerRegistry.register(provider);
  }
  const modelRegistry = new ModelRegistry(providerRegistry);
  const accountRegistry = new AccountRegistry();
  const seen = new Set<string>();
  for (const provider of providers) {
    const account = provider.getAccount();
    if (!seen.has(account.accountResourceId)) {
      seen.add(account.accountResourceId);
      accountRegistry.register(account, credentialsByAccount[account.accountResourceId]);
    }
  }
  return { providerRegistry, modelRegistry, accountRegistry };
}

export function createPhase1System(root = DEFAULT_WORKSPACE_ROOT) {
  const providers = createMockProviders();
  const registries = buildRegistries(providers);
  const core = buildCore(providers, createMockPolicies(), root, { accountRegistry: registries.accountRegistry });
  const agentLayer = buildAgentLayer(root, core, registries.modelRegistry);
  return { ...core, ...registries, ...agentLayer, quotaManager: new QuotaManager() };
}

export function createPhase2System(root = DEFAULT_WORKSPACE_ROOT) {
  const geminiProvider = createGeminiProvider("gemini");
  const anthropicProvider = createAnthropicProvider("anthropic");
  const openaiProvider = createOpenAIProvider("openai");
  const openrouterProvider = createOpenRouterProvider("openrouter");
  const ollamaProvider = createOllamaProvider("local");
  const compatProviders = COMPAT_PROVIDERS.map((spec) => createCompatProvider(spec.providerId));
  const providers: ProviderAdapter[] = [
    ...createMockProviders(),
    geminiProvider,
    anthropicProvider,
    openaiProvider,
    openrouterProvider,
    ...compatProviders,
    ollamaProvider,
  ];
  const policies: ProviderPolicy[] = [
    ...createMockPolicies(),
    createGeminiPolicy("gemini"),
    createAnthropicPolicy("anthropic"),
    createOpenAIPolicy("openai"),
    createOpenRouterPolicy("openrouter"),
    ...COMPAT_PROVIDERS.map((spec) => createCompatPolicy(spec.providerId, spec.envName)),
    createOllamaPolicy("local"),
  ];
  const credentials: Record<string, CredentialRef> = {
    [geminiProvider.getAccount().accountResourceId]: createGeminiCredentialRef("gemini"),
    [anthropicProvider.getAccount().accountResourceId]: createAnthropicCredentialRef("anthropic"),
    [openaiProvider.getAccount().accountResourceId]: createOpenAICredentialRef("openai"),
    [openrouterProvider.getAccount().accountResourceId]: createOpenRouterCredentialRef("openrouter"),
  };
  for (const spec of COMPAT_PROVIDERS) {
    const accountResourceId = createCompatAccount(spec.providerId, spec.models.map((model) => model.modelId)).accountResourceId;
    credentials[accountResourceId] = createCompatCredentialRef(spec.providerId, spec.envName);
  }
  const registries = buildRegistries(providers, credentials);
  const quotaManager = new QuotaManager();
  const core = buildCore(providers, policies, root, { accountRegistry: registries.accountRegistry, quotaManager });
  const agentLayer = buildAgentLayer(root, core, registries.modelRegistry);
  return { ...core, ...registries, ...agentLayer, quotaManager };
}

/** Phase 16 — extra registered accounts (accountManager). The base
 * createPhase2System stays untouched; this variant is opt-in: it adds one
 * provider per extra account (unique providerId derived from the account
 * resource id, e.g. acct_gemini_extra_0 -> gemini_extra_0), an env-backed
 * credential ref and a matching policy, plus the optional router account
 * gate. No secrets are read or stored here — only the env name. */
export function createPhase2SystemWithAccounts(
  root = DEFAULT_WORKSPACE_ROOT,
  options: {
    accountGate?: (account: AccountResource) => boolean;
    extraAccounts?: ExtraAccountSpec[];
    /** Phase 17 — OAuth-backed (secret-store) accounts. Provider construction
     *  is supplied by the connection layer via `makeProvider` so core/system
     *  never imports an OAuth client; only the account shape, policy and a
     *  secret-store credential ref (no env name, no values) are built here. */
    oauthAccounts?: OAuthAccountSpec[];
  } = {}
) {
  const geminiProvider = createGeminiProvider("gemini");
  const anthropicProvider = createAnthropicProvider("anthropic");
  const openaiProvider = createOpenAIProvider("openai");
  const openrouterProvider = createOpenRouterProvider("openrouter");
  const ollamaProvider = createOllamaProvider("local");
  const compatProviders = COMPAT_PROVIDERS.map((spec) => createCompatProvider(spec.providerId));
  const baseProviders: ProviderAdapter[] = [
    geminiProvider,
    anthropicProvider,
    openaiProvider,
    openrouterProvider,
    ...compatProviders,
    ollamaProvider,
  ];
  const providers: ProviderAdapter[] = [...createMockProviders(), ...baseProviders];
  const policies: ProviderPolicy[] = [
    ...createMockPolicies(),
    createGeminiPolicy("gemini"),
    createAnthropicPolicy("anthropic"),
    createOpenAIPolicy("openai"),
    createOpenRouterPolicy("openrouter"),
    ...COMPAT_PROVIDERS.map((spec) => createCompatPolicy(spec.providerId, spec.envName)),
    createOllamaPolicy("local"),
  ];
  const credentials: Record<string, CredentialRef> = {
    [geminiProvider.getAccount().accountResourceId]: createGeminiCredentialRef("gemini"),
    [anthropicProvider.getAccount().accountResourceId]: createAnthropicCredentialRef("anthropic"),
    [openaiProvider.getAccount().accountResourceId]: createOpenAICredentialRef("openai"),
    [openrouterProvider.getAccount().accountResourceId]: createOpenRouterCredentialRef("openrouter"),
  };
  for (const spec of COMPAT_PROVIDERS) {
    const accountResourceId = createCompatAccount(spec.providerId, spec.models.map((model) => model.modelId)).accountResourceId;
    credentials[accountResourceId] = createCompatCredentialRef(spec.providerId, spec.envName);
  }
  for (const spec of options.extraAccounts ?? []) {
    const extraProvider = createExtraProvider(spec);
    providers.push(extraProvider);
    policies.push(createExtraPolicy(spec));
    credentials[spec.accountResourceId] = {
      credentialRefId: `cred_${spec.accountResourceId}`,
      providerId: spec.accountResourceId.slice("acct_".length),
      accountResourceId: spec.accountResourceId,
      secretBackend: "environment",
      secretName: spec.envName,
      scopeSummary: "Phase 16 — حساب مسجل إضافي (مفتاح API من البيئة فقط).",
      createdAt: spec.registeredAt,
      rotatedAt: null,
      enabled: spec.enabled,
    };
  }
  for (const spec of options.oauthAccounts ?? []) {
    const providerId = spec.accountResourceId.slice("acct_".length);
    const account: AccountResource = {
      accountResourceId: spec.accountResourceId,
      providerId,
      accountIdentifier: spec.accountIdentifier,
      authenticationMethod: "oauth",
      policyStatus: "UNKNOWN",
      enabled: spec.enabled,
      availableModels: baseModelsFor(spec.providerId),
      quota: null,
      lastPolicyVerification: null,
    };
    providers.push(spec.makeProvider(account));
    policies.push(createExtraPolicy(spec));
    credentials[spec.accountResourceId] = {
      credentialRefId: `cred_${spec.accountResourceId}`,
      providerId,
      accountResourceId: spec.accountResourceId,
      secretBackend: "secret_store",
      secretName: "",
      scopeSummary: "Phase 17 — حساب متصل عبر OAuth رسمي (SecretStore/DPAPI؛ لا يوجد اسم بيئة، ولا تُخزن أي قيمة هنا).",
      createdAt: spec.registeredAt,
      rotatedAt: null,
      enabled: spec.enabled,
    };
  }
  const registries = buildRegistries(providers, credentials);
  const quotaManager = new QuotaManager();
  const core = buildCore(providers, policies, root, {
    accountRegistry: registries.accountRegistry,
    quotaManager,
    accountGate: options.accountGate,
  });
  const agentLayer = buildAgentLayer(root, core, registries.modelRegistry);
  return { ...core, ...registries, ...agentLayer, quotaManager };
}

export interface ExtraAccountSpec {
  providerId: string;
  accountResourceId: string;
  accountIdentifier: string;
  envName: string;
  enabled: boolean;
  registeredAt: string;
}

/** Phase 17 — OAuth-backed account spec. `makeProvider` receives the fully
 *  built account (providerId derived from the account resource id) and
 *  returns the provider instance (token/key provider wired by the
 *  connection layer, never imported by core). */
export interface OAuthAccountSpec {
  providerId: string;
  accountResourceId: string;
  accountIdentifier: string;
  enabled: boolean;
  registeredAt: string;
  makeProvider: (account: AccountResource) => ProviderAdapter;
}

function extraProviderId(accountResourceId: string): string {
  return accountResourceId.slice("acct_".length);
}

function createExtraProvider(spec: ExtraAccountSpec): ProviderAdapter {
  const providerId = extraProviderId(spec.accountResourceId);
  const baseModels = baseModelsFor(spec.providerId);
  const account: AccountResource = {
    accountResourceId: spec.accountResourceId,
    providerId,
    accountIdentifier: spec.accountIdentifier,
    authenticationMethod: "api_key",
    policyStatus: "UNKNOWN",
    enabled: spec.enabled,
    availableModels: baseModels,
    quota: null,
    lastPolicyVerification: null,
  };
  switch (spec.providerId) {
    case "gemini":
      return createGeminiProvider(providerId, spec.envName, account);
    case "openai":
      return createOpenAIProvider(providerId, spec.envName, account);
    case "anthropic":
      return createAnthropicProvider(providerId, spec.envName, account);
    case "openrouter":
      return createOpenRouterProvider(providerId, spec.envName, account);
    default:
      throw new Error(`unsupported_provider:${spec.providerId}`);
  }
}

function baseModelsFor(providerId: string): string[] {
  switch (providerId) {
    case "gemini":
      return createGeminiAccount("gemini").availableModels;
    case "openai":
      return createOpenAIAccount("openai").availableModels;
    case "anthropic":
      return createAnthropicAccount("anthropic").availableModels;
    case "openrouter":
      return createOpenRouterAccount("openrouter").availableModels;
    default:
      return [];
  }
}

function createExtraPolicy(spec: { providerId: string; accountResourceId: string }): ProviderPolicy {
  const providerId = spec.accountResourceId.slice("acct_".length);
  switch (spec.providerId) {
    case "gemini":
      return createGeminiPolicy(providerId);
    case "openai":
      return createOpenAIPolicy(providerId);
    case "anthropic":
      return createAnthropicPolicy(providerId);
    case "openrouter":
      return createOpenRouterPolicy(providerId);
    default:
      throw new Error(`unsupported_provider:${spec.providerId}`);
  }
}
