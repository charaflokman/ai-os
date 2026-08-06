import { redactSecrets } from "./tracing.ts";
import { readJsonStrict, writeJsonAtomic } from "./atomicStore.ts";

export type FeedbackAction = "accepted" | "rejected" | "modified" | "ignored";
export type EntityKind = "skill" | "tool" | "agent" | "plugin" | "model" | "workflow";

export interface RecommendationFeedback {
  recommendationId: string;
  action: FeedbackAction;
  entityId: string;
  entityKind: EntityKind;
  timestamp: string;
  correctionText?: string;
}

export interface PerformanceSignal {
  entityId: string;
  entityKind: EntityKind;
  success: boolean;
  durationMs?: number;
  timestamp: string;
}

export interface RoutingPreference {
  taskType: string;
  preferredModelId: string;
  preferredProviderId: string;
  success: boolean;
  timestamp: string;
}

export interface LearningData {
  feedbacks: RecommendationFeedback[];
  signals: PerformanceSignal[];
  routingPreferences: RoutingPreference[];
}

/**
 * LearningLayer — behavioral and system outcome learning system for JARVIS.
 *
 * Safely aggregates user feedback and performance signals, adjusts model/tool
 * rankings, and validates that no raw credentials leak into system models.
 */
export class LearningLayer {
  private readonly filePath: string;
  private data: LearningData = {
    feedbacks: [],
    signals: [],
    routingPreferences: [],
  };

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  /**
   * Load learning data from JSON.
   */
  async load(): Promise<void> {
    const result = await readJsonStrict<LearningData>(this.filePath);
    if (result.ok) {
      this.data = {
        feedbacks: result.value.feedbacks ?? [],
        signals: result.value.signals ?? [],
        routingPreferences: result.value.routingPreferences ?? [],
      };
    } else {
      this.data = { feedbacks: [], signals: [], routingPreferences: [] };
    }
  }

  /**
   * Save learning data atomically.
   */
  async save(): Promise<void> {
    await writeJsonAtomic(this.filePath, this.data);
  }

  /**
   * Fail-closed check to reject any explicit API key or credential literal
   */
  private containsCredential(value: string): boolean {
    const redacted = redactSecrets(value);
    if (redacted.includes("[REDACTED]")) {
      return true;
    }
    const credentialNames = /\b(password|passwd|api_key|apikey|secret_key|private_key|token|auth_token|bearer)\b/iu;
    if (credentialNames.test(value) && (value.includes(":") || value.includes("="))) {
      return true;
    }
    return false;
  }

  /**
   * Records user corrections / feedback on JARVIS recommendations.
   */
  async recordFeedback(feedback: Omit<RecommendationFeedback, "timestamp">): Promise<RecommendationFeedback> {
    if (feedback.correctionText && this.containsCredential(feedback.correctionText)) {
      throw new Error("Security block: Correction input contains credentials, API keys, or sensitive patterns and is rejected.");
    }

    const entry: RecommendationFeedback = {
      ...feedback,
      correctionText: feedback.correctionText ? redactSecrets(feedback.correctionText.trim()) : undefined,
      timestamp: new Date().toISOString(),
    };

    this.data.feedbacks.push(entry);
    await this.save();
    return entry;
  }

  /**
   * Records execution signals (success/failure metrics of tools, agents, skills).
   */
  async recordPerformanceSignal(signal: Omit<PerformanceSignal, "timestamp">): Promise<PerformanceSignal> {
    const entry: PerformanceSignal = {
      ...signal,
      timestamp: new Date().toISOString(),
    };

    this.data.signals.push(entry);
    await this.save();
    return entry;
  }

  /**
   * Records model routing outcomes for task types.
   */
  async recordRoutingPreference(pref: Omit<RoutingPreference, "timestamp">): Promise<RoutingPreference> {
    const entry: RoutingPreference = {
      ...pref,
      timestamp: new Date().toISOString(),
    };

    this.data.routingPreferences.push(entry);
    await this.save();
    return entry;
  }

  /**
   * Computes statistics for a given entity (success rate).
   */
  getPerformanceMetrics(entityId: string): { successCount: number; failureCount: number; successRate: number } {
    const entitySignals = this.data.signals.filter((s) => s.entityId === entityId);
    if (entitySignals.length === 0) {
      return { successCount: 0, failureCount: 0, successRate: 1.0 }; // Assume high reliability initially
    }
    const successCount = entitySignals.filter((s) => s.success).length;
    const failureCount = entitySignals.length - successCount;
    return {
      successCount,
      failureCount,
      successRate: successCount / entitySignals.length,
    };
  }

  /**
   * Ranks preferred models for a task type based on accumulated routing outcomes.
   */
  getPreferredModelsForTaskType(taskType: string): { modelId: string; providerId: string; successRate: number }[] {
    const prefs = this.data.routingPreferences.filter((p) => p.taskType === taskType);
    if (prefs.length === 0) {
      return [];
    }

    const counts: Record<string, { modelId: string; providerId: string; successCount: number; totalCount: number }> = {};
    for (const p of prefs) {
      const key = `${p.preferredProviderId}:${p.preferredModelId}`;
      if (!counts[key]) {
        counts[key] = {
          modelId: p.preferredModelId,
          providerId: p.preferredProviderId,
          successCount: 0,
          totalCount: 0,
        };
      }
      counts[key].totalCount++;
      if (p.success) {
        counts[key].successCount++;
      }
    }

    return Object.values(counts)
      .map((c) => ({
        modelId: c.modelId,
        providerId: c.providerId,
        successRate: c.successCount / c.totalCount,
      }))
      .sort((a, b) => b.successRate - a.successRate);
  }

  listFeedbacks(): RecommendationFeedback[] {
    return [...this.data.feedbacks];
  }

  listSignals(): PerformanceSignal[] {
    return [...this.data.signals];
  }

  listRoutingPreferences(): RoutingPreference[] {
    return [...this.data.routingPreferences];
  }
}
