import type { ModelRegistry } from "./modelRegistry.ts";
import type { ProviderRegistry } from "./providerRegistry.ts";
import type { AccountRegistry } from "./accountRegistry.ts";
import type { PolicyEngine } from "./policy.ts";
import type { ExecutableToolRegistry, SkillRegistry } from "./skill.ts";
import type { ModeManager } from "./jarvisMode.ts";
import type { LearningLayer } from "./learning.ts";
import { hasQuota } from "./quota.ts";

export interface Recommendation {
  id: string;
  entityId: string;
  entityKind: "skill" | "tool" | "agent" | "plugin" | "model" | "workflow";
  text: string;
  explanations: string[];
  score: number;
}

export interface RecommendationContext {
  taskType?: string;
  requiredCapabilities?: string[];
  privacyLevel?: "LOCAL_ONLY" | "STANDARD";
  estimatedTokens?: number;
  activeModeId?: string;
}

/**
 * RecommendationEngine — JARVIS secure, explainable recommendation engine.
 *
 * Generates contextual recommendations for agents, models, skills, tools, and
 * workflows, strictly respecting active modes, model policies, account quotas,
 * and privacy boundaries.
 */
export class RecommendationEngine {
  private readonly modelRegistry?: ModelRegistry;
  private readonly providerRegistry?: ProviderRegistry;
  private readonly accountRegistry?: AccountRegistry;
  private readonly policyEngine?: PolicyEngine;
  private readonly toolRegistry?: ExecutableToolRegistry;
  private readonly skillRegistry?: SkillRegistry;
  private readonly modeManager: ModeManager;
  private readonly learningLayer?: LearningLayer;

  constructor(dependencies: {
    modelRegistry?: ModelRegistry;
    providerRegistry?: ProviderRegistry;
    accountRegistry?: AccountRegistry;
    policyEngine?: PolicyEngine;
    toolRegistry?: ExecutableToolRegistry;
    skillRegistry?: SkillRegistry;
    modeManager: ModeManager;
    learningLayer?: LearningLayer;
  }) {
    this.modelRegistry = dependencies.modelRegistry;
    this.providerRegistry = dependencies.providerRegistry;
    this.accountRegistry = dependencies.accountRegistry;
    this.policyEngine = dependencies.policyEngine;
    this.toolRegistry = dependencies.toolRegistry;
    this.skillRegistry = dependencies.skillRegistry;
    this.modeManager = dependencies.modeManager;
    this.learningLayer = dependencies.learningLayer;
  }

  /**
   * Generates custom, contextual, and explainable recommendations.
   */
  recommend(context: RecommendationContext): Recommendation[] {
    const recommendations: Recommendation[] = [];
    const activeMode = this.modeManager.getActiveMode();
    const reqCaps = context.requiredCapabilities ?? [];
    const privacy = context.privacyLevel ?? "STANDARD";

    // 1. Recommend Models/Providers
    if (this.modelRegistry && this.providerRegistry && this.policyEngine && this.accountRegistry) {
      const models = this.modelRegistry.getAll();
      const requiredTokens = context.estimatedTokens ?? 1000;

      for (const model of models) {
        const explanations: string[] = [];
        const qualityScore = (model.metadata.qualityScore as number) ?? 0.5;
        let score = qualityScore * 10;
        let blocked = false;

        // Constraint A: Privacy Gating (LOCAL_ONLY)
        if (privacy === "LOCAL_ONLY" && model.metadata.providerKind !== "local") {
          // Cloud models completely blocked on LOCAL_ONLY
          blocked = true;
          explanations.push(`Blocked by LOCAL_ONLY privacy policy constraint: model is cloud-hosted.`);
        }

        // Constraint B: Policy Engine
        const provider = this.providerRegistry.get(model.providerId);
        const accountRaw = provider ? provider.getAccount() : undefined;
        const account = accountRaw ? this.accountRegistry.get(accountRaw.accountResourceId) : undefined;

        if (account) {
          const decision = this.policyEngine.canUseResource(account, "api_call");
          if (!decision.allowed) {
            blocked = true;
            explanations.push(`Blocked by model policy: ${decision.reasons.join("; ")}`);
          }
        } else {
          blocked = true;
          explanations.push(`Blocked by model policy: Account is unregistered or missing.`);
        }

        // Constraint C: Quota snapshot checks
        if (account && !hasQuota(account, requiredTokens)) {
          blocked = true;
          explanations.push(`Blocked by quota: Account lacks sufficient TPM/RPM credits.`);
        }

        // Scoring modifications based on Jarvis Mode context
        if (activeMode.id === "DEVELOPMENT" && model.capabilities.coding) {
          score += 3;
          explanations.push("Model supports advanced coding capabilities, which is preferred in DEVELOPMENT mode.");
        }
        if (activeMode.id === "RESEARCH" && model.capabilities.research) {
          score += 3;
          explanations.push("Model supports large reasoning capabilities, which is preferred in RESEARCH mode.");
        }

        // Factor in learned performance signals
        if (this.learningLayer) {
          const rating = this.learningLayer.getPerformanceMetrics(model.modelId);
          if (rating.successCount > 0) {
            const performanceBonus = rating.successRate * 4;
            score += performanceBonus;
            explanations.push(`Performance: model has a history of ${rating.successCount} successful task executions (${(rating.successRate * 100).toFixed(0)}% success rate).`);
          }
        }

        if (!blocked) {
          explanations.unshift(`Selected based on model quality rating (${qualityScore.toFixed(2)}) and operational compatibility.`);
          recommendations.push({
            id: `rec_model_${model.modelId}`,
            entityId: model.modelId,
            entityKind: "model",
            text: `Use ${model.modelId} on provider ${model.providerId}.`,
            explanations,
            score: Math.round(score),
          });
        }
      }
    }

    // 2. Recommend Skills
    if (this.skillRegistry) {
      const skills = this.skillRegistry.listSkills();
      for (const skill of skills) {
        const explanations: string[] = [];
        let score = 5;
        let matchesCapability = false;

        // Check if skill supplies any of the required capabilities
        for (const cap of reqCaps) {
          if (skill.capabilities.includes(cap)) {
            matchesCapability = true;
            score += 5;
            explanations.push(`Matches task's required capability: "${cap}".`);
          }
        }

        // Mode relevance
        if (activeMode.preferredSkills.includes(skill.id)) {
          score += 4;
          explanations.push(`Skill is preferred by the active JARVIS mode: "${activeMode.name}".`);
        }

        // Performance history
        if (this.learningLayer) {
          const metrics = this.learningLayer.getPerformanceMetrics(skill.id);
          if (metrics.successCount > 0) {
            score += metrics.successRate * 3;
            explanations.push(`Performance: has completed ${metrics.successCount} tasks with a ${(metrics.successRate * 100).toFixed(0)}% success rate.`);
          }
        }

        if (matchesCapability || activeMode.preferredSkills.includes(skill.id)) {
          recommendations.push({
            id: `rec_skill_${skill.id}`,
            entityId: skill.id,
            entityKind: "skill",
            text: `Activate skill "${skill.name}" (version ${skill.version}).`,
            explanations,
            score: Math.round(score),
          });
        }
      }
    }

    // 3. Recommend Tools
    if (this.toolRegistry) {
      const tools = this.toolRegistry.listTools();
      for (const tool of tools) {
        const explanations: string[] = [];
        let score = 5;
        let matchesCapability = false;

        for (const cap of reqCaps) {
          if (tool.capabilities.includes(cap)) {
            matchesCapability = true;
            score += 5;
            explanations.push(`Tool supports required capability: "${cap}".`);
          }
        }

        if (activeMode.preferredTools.includes(tool.id)) {
          score += 4;
          explanations.push(`Tool is preferred by active JARVIS mode: "${activeMode.name}".`);
        }

        if (this.learningLayer) {
          const metrics = this.learningLayer.getPerformanceMetrics(tool.id);
          if (metrics.successCount > 0) {
            score += metrics.successRate * 3;
            explanations.push(`Performance: completed tool calls successfully with ${(metrics.successRate * 100).toFixed(0)}% success rate.`);
          }
        }

        if (matchesCapability || activeMode.preferredTools.includes(tool.id)) {
          recommendations.push({
            id: `rec_tool_${tool.id}`,
            entityId: tool.id,
            entityKind: "tool",
            text: `Execute tool "${tool.name}" to satisfy task capabilities.`,
            explanations,
            score: Math.round(score),
          });
        }
      }
    }

    // 4. Recommend Workflows
    for (const flowId of activeMode.preferredWorkflows) {
      const explanations: string[] = [
        `Workflow "${flowId}" is pre-composed and optimized for active JARVIS mode: "${activeMode.name}".`
      ];
      let score = 8;

      recommendations.push({
        id: `rec_wf_${flowId}`,
        entityId: flowId,
        entityKind: "workflow",
        text: `Trigger pre-configured workflow: "${flowId}".`,
        explanations,
        score,
      });
    }

    // Sort by final relevance score descending
    return recommendations.sort((a, b) => b.score - a.score);
  }
}
