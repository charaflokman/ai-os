import type { AccountResource, DifficultyProfile, MissionBrief, ModelCatalogEntry, QuotaSnapshot, ResourcePlan, RouteDecision } from "./types.ts";
import type { CapabilityMap, ProviderAdapter, ProviderHealth } from "../providers/types.ts";
import { hasQuota, allocateAcrossRoutes } from "./quota.ts";
import { PolicyEngine } from "./policy.ts";
import type { AccountRegistry } from "./accountRegistry.ts";

export interface RouterIntegration {
  accountRegistry?: AccountRegistry;
  /**
   * Phase 16 — optional account-availability gate (G). When provided, an
   * account failing the gate is excluded from legal candidates and
   * fallbacks. Disabled accounts are already excluded via mergedAccount;
   * the gate adds credential-presence filtering. Default (undefined):
   * behavior unchanged.
   */
  accountGate?: (account: AccountResource) => boolean;
}

export class ModelRouter {
  private readonly providers: ProviderAdapter[];
  private readonly policyEngine: PolicyEngine;
  private readonly integration: RouterIntegration;

  constructor(providers: ProviderAdapter[], policyEngine: PolicyEngine, integration: RouterIntegration = {}) {
    this.providers = providers;
    this.policyEngine = policyEngine;
    this.integration = integration;
  }

  buildResourcePlan(mission: MissionBrief, difficulty: DifficultyProfile): ResourcePlan {
    const requiredTokens = difficulty.expectedInputTokens + difficulty.expectedOutputTokens;
    const requiredCaps = routeRequiredCapabilities(difficulty);
    const candidates = this.providers.flatMap((provider) => {
      const account = provider.getAccount();
      return provider.listModels().map((model) => this.toRoute(model, account, difficulty));
    });

    const blockedReasons: string[] = [];
    const legalCandidates = candidates.filter((route) => {
      const provider = this.providers.find((item) => item.providerId === route.providerId);
      if (!provider) return false;
      const account = this.accountFor(route);
      if (!account) return false;
      if (this.integration.accountGate && !this.integration.accountGate(account)) {
        blockedReasons.push(`${route.providerId}:${route.accountResourceId}: الحساب غير متاح (معطّل أو لا توجد بيانات اعتماد صالحة).`);
        return false;
      }
      const decision = this.policyEngine.canUseResource(account, "api_call");
      if (!decision.allowed) {
        blockedReasons.push(...decision.reasons.map((reason) => `${route.providerId}: ${reason}`));
        return false;
      }
      if (providerUnavailable(provider)) {
        blockedReasons.push(`${route.modelId}: المزوّد غير متاح حالياً.`);
        return false;
      }
      const model = provider.listModels().find((item) => item.modelId === route.modelId);
      if (!model?.available) {
        blockedReasons.push(`${route.modelId}: النموذج غير متاح.`);
        return false;
      }
      if (model.policyStatus === "PROHIBITED") {
        blockedReasons.push(`${route.modelId}: سياسة النموذج تمنع الاستخدام.`);
        return false;
      }
      if (model.policyStatus === "UNKNOWN") {
        blockedReasons.push(`${route.modelId}: سياسة النموذج غير واضحة.`);
        return false;
      }
      if (model.contextWindowTokens < requiredTokens) {
        blockedReasons.push(`${route.modelId}: نافذة السياق غير كافية.`);
        return false;
      }
      const caps = provider.getCapabilities(model.modelId);
      const missing = getMissingCapabilities(caps, requiredCaps);
      if (missing.length > 0) {
        blockedReasons.push(`${route.modelId}: يفتقد للقدرات المطلوبة (${missing.join(", ")}).`);
        return false;
      }
      return true;
    }).sort((a, b) => this.scoreRoute(b, difficulty) - this.scoreRoute(a, difficulty));

    const quotaBlockedReasons: string[] = [];
    let selected: RouteDecision | null = null;
    for (const route of legalCandidates) {
      const account = this.accountFor(route);
      if (!account || !hasQuota(account, requiredTokens)) {
        quotaBlockedReasons.push(`${route.modelId}: quota غير كافية لتنفيذ المهمة.`);
        continue;
      }
      selected = route;
      break;
    }

    const accounts = this.providers.map((provider) => this.mergedAccount(provider.getAccount()));
    const splitAllocation = selected ? [] : allocateAcrossRoutes(legalCandidates, accounts, requiredTokens);

    return {
      taskId: mission.taskId,
      legalCandidates: legalCandidates.map((route, index) => ({
        ...route,
        fallbackModelIds: legalCandidates.slice(index + 1, index + 4).map((item) => item.modelId)
      })),
      selected,
      splitAllocation,
      blockedReasons: [...new Set([...blockedReasons, ...quotaBlockedReasons])]
    };
  }

  fallbackRoutes(primary: RouteDecision, difficulty: DifficultyProfile): RouteDecision[] {
    const requiredTokens = difficulty.expectedInputTokens + difficulty.expectedOutputTokens;
    const requiredCaps = routeRequiredCapabilities(difficulty);
    const routes = this.providers.flatMap((provider) => {
      const account = provider.getAccount();
      return provider.listModels().map((model) => this.toRoute(model, account, difficulty));
    });
    return routes
      .filter((route) => route.modelId !== primary.modelId)
      .filter((route) => {
        const account = this.accountFor(route);
        const provider = this.providers.find((item) => item.providerId === route.providerId);
        const model = provider?.listModels().find((item) => item.modelId === route.modelId);
        if (!account || !model?.available || model.policyStatus === "PROHIBITED" || model.policyStatus === "UNKNOWN") return false;
        if (this.integration.accountGate && !this.integration.accountGate(account)) return false;
        if (!this.policyEngine.canUseResource(account, "api_call").allowed) return false;
        if (provider && providerUnavailable(provider)) return false;
        if (model.contextWindowTokens < requiredTokens) return false;
        if (!hasQuota(account, requiredTokens)) return false;
        const caps = provider!.getCapabilities(model.modelId);
        return getMissingCapabilities(caps, requiredCaps).length === 0;
      })
      .sort((a, b) => this.scoreRoute(b, difficulty) - this.scoreRoute(a, difficulty));
  }

  private toRoute(model: ModelCatalogEntry, account: AccountResource, difficulty: DifficultyProfile): RouteDecision {
    const input = difficulty.expectedInputTokens;
    const output = difficulty.expectedOutputTokens;
    return {
      providerId: model.providerId,
      providerKind: model.providerKind,
      accountResourceId: account.accountResourceId,
      modelId: model.modelId,
      reason: `اختيار مبدئي حسب الجودة (${model.qualityScore})، الكلفة، quota، وسياسة المزوّد.`,
      estimatedInputTokens: input,
      estimatedOutputTokens: output,
      estimatedLatencyMs: model.latencyMs,
      estimatedCostUsd: (input / 1_000_000) * model.inputCostPerMillion + (output / 1_000_000) * model.outputCostPerMillion,
      fallbackModelIds: []
    };
  }

  private scoreRoute(route: RouteDecision, difficulty: DifficultyProfile): number {
    const provider = this.providers.find((item) => item.providerId === route.providerId);
    const model = provider?.listModels().find((item) => item.modelId === route.modelId);
    if (!model) return Number.NEGATIVE_INFINITY;
    const qualityWeight = difficulty.reasoningComplexity === "high" || difficulty.codingComplexity === "high"
      ? 100
      : difficulty.reasoningComplexity === "medium" || difficulty.codingComplexity === "medium"
      ? 50
      : 20;
    const costPenalty = route.estimatedCostUsd * 30;
    const latencyPenalty = route.estimatedLatencyMs / 1000;
    const localBonus = route.providerKind === "local" && difficulty.risk !== "high" ? 2 : 0;
    const taskFitBonus = model.taskTypes.some((type) => missionTaskKind(difficulty).includes(type)) ? 15 : 0;
    const caps = provider!.getCapabilities(model.modelId);
    const capabilityBonus = capabilityScore(caps, difficulty);
    return model.qualityScore * qualityWeight + model.reliabilityScore * 20 + taskFitBonus + localBonus + capabilityBonus - costPenalty - latencyPenalty;
  }

  private accountFor(route: RouteDecision): AccountResource | undefined {
    const account = this.providers.find((provider) => provider.providerId === route.providerId)?.getAccount();
    return account ? this.mergedAccount(account) : undefined;
  }

  private mergedAccount(account: AccountResource): AccountResource {
    const registered = this.integration.accountRegistry?.get(account.accountResourceId);
    if (!registered) return account;
    return {
      ...account,
      enabled: account.enabled && registered.enabled,
      quota: mergeQuota(account.quota, registered.quota)
    };
  }
}

function providerUnavailable(provider: ProviderAdapter): boolean {
  try {
    const health = provider.healthCheck(false);
    if (health && typeof health === "object" && !(health instanceof Promise)) {
      return (health as ProviderHealth).status === "UNAVAILABLE";
    }
  } catch {
    // An errored health probe should not silently kill routing; rely on policy/model filters.
  }
  return false;
}

function mergeQuota(primary: QuotaSnapshot | null, secondary: QuotaSnapshot | null): QuotaSnapshot | null {
  if (!primary) return secondary ? { ...secondary } : null;
  if (!secondary) return { ...primary };
  const creditsRemaining =
    primary.creditsRemaining !== null && secondary.creditsRemaining !== null
      ? Math.min(primary.creditsRemaining, secondary.creditsRemaining)
      : (primary.creditsRemaining ?? secondary.creditsRemaining);
  return {
    ...primary,
    rpmLimit: Math.min(primary.rpmLimit, secondary.rpmLimit),
    tpmLimit: Math.min(primary.tpmLimit, secondary.tpmLimit),
    rpdLimit: Math.min(primary.rpdLimit, secondary.rpdLimit),
    rpmRemaining: Math.min(primary.rpmRemaining, secondary.rpmRemaining),
    tpmRemaining: Math.min(primary.tpmRemaining, secondary.tpmRemaining),
    rpdRemaining: Math.min(primary.rpdRemaining, secondary.rpdRemaining),
    creditsRemaining,
    resetAt: primary.resetAt < secondary.resetAt ? primary.resetAt : secondary.resetAt
  };
}

function missionTaskKind(difficulty: DifficultyProfile): string[] {
  if (difficulty.codingComplexity === "high") return ["coding", "architecture", "complex"];
  if (difficulty.codingComplexity === "medium") return ["coding"];
  if (difficulty.researchComplexity !== "low") return ["research"];
  return ["simple", "summary"];
}

function routeRequiredCapabilities(difficulty: DifficultyProfile): Partial<CapabilityMap> {
  const required: Partial<CapabilityMap> = {};
  if (difficulty.codingComplexity === "high") required.coding = true;
  if (difficulty.reasoningComplexity === "high") required.reasoning = true;
  if (difficulty.researchComplexity === "high") required.research = true;
  if (difficulty.contextRequirements === "large") required.long_context = true;
  return required;
}

function getMissingCapabilities(caps: CapabilityMap, required: Partial<CapabilityMap>): string[] {
  const missing: string[] = [];
  for (const [key, required_val] of Object.entries(required)) {
    if (required_val === true) {
      const capKey = key as keyof CapabilityMap;
      if (!caps[capKey]) missing.push(key);
    }
  }
  return missing;
}

function capabilityScore(caps: CapabilityMap, difficulty: DifficultyProfile): number {
  let score = 0;
  if (difficulty.codingComplexity === "high" && caps.coding) score += 20;
  if (difficulty.codingComplexity === "medium" && caps.coding) score += 10;
  if (difficulty.reasoningComplexity === "high" && caps.reasoning) score += 20;
  if (difficulty.reasoningComplexity === "medium" && caps.reasoning) score += 10;
  if (difficulty.researchComplexity !== "low" && caps.research) score += 15;
  if (difficulty.contextRequirements === "large" && caps.long_context) score += 10;
  return score;
}
