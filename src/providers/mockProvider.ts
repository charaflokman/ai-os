import type { AccountResource, ModelCatalogEntry, ProviderKind } from "../core/types.ts";
import { consumeQuota, hasQuota } from "../core/quota.ts";
import type {
  CapabilityMap,
  CompletionRequest,
  MockCompletionRequest,
  MockCompletionResult,
  ProviderAdapter,
  ProviderErrorClass,
  ProviderExecutionResult,
  ProviderHealth,
  ProviderStreamResult,
  Quota,
  StreamEvent,
  Usage,
} from "./types.ts";
import type { ToolCall } from "../core/tools.ts";
import { defaultCapabilities } from "./types.ts";

// Re-export Phase 1 types for backward compatibility
export type { MockCompletionRequest, MockCompletionResult, ProviderAdapter } from "./types.ts";

/**
 * MockProvider — Phase 2.2 compliant mock implementation of ProviderAdapter.
 *
 * Supports the full Phase 2.2 interface (execute, getCapabilities, estimateTokens,
 * getQuota, healthCheck, classifyError) while retaining the Phase 1 complete() method
 * for backward compatibility with existing Router and Executor code.
 */
export class MockProvider implements ProviderAdapter {
  /** Test helpers — set these to simulate provider failures. */
  public failNext = false;
  public unavailable = false;
  public timeoutNext = false;
  public malformedNext = false;

  /** When set, the next successful execute() returns these headers in metadata.rateLimitHeaders. */
  public nextRateLimitHeaders: Record<string, string> | null = null;

  /** When set, the next successful execute() returns these tool calls instead of content. */
  public nextToolCalls: ToolCall[] | null = null;

  /** Records the most recent CompletionRequest for behavioral assertions. */
  public lastRequest: CompletionRequest | null = null;

  public readonly providerId: string;
  public readonly providerKind: ProviderKind;
  private account: AccountResource;
  private readonly models: ModelCatalogEntry[];
  private readonly capabilityOverrides: Map<string, CapabilityMap>;

  constructor(
    providerId: string,
    providerKind: ProviderKind,
    account: AccountResource,
    models: ModelCatalogEntry[],
    capabilityOverrides?: Map<string, CapabilityMap>
  ) {
    this.providerId = providerId;
    this.providerKind = providerKind;
    this.account = account;
    this.models = models;
    this.capabilityOverrides = capabilityOverrides ?? new Map();
  }

  listModels(): ModelCatalogEntry[] {
    return this.models.map((model) => ({ ...model }));
  }

  getAccount(): AccountResource {
    return {
      ...this.account,
      quota: this.account.quota ? { ...this.account.quota } : null,
      availableModels: [...this.account.availableModels],
    };
  }

  setAccount(account: AccountResource): void {
    this.account = account;
  }

  syncAccount(account: AccountResource): void {
    this.setAccount(account);
  }

  // -----------------------------------------------------------------------
  // Phase 2.2 — Capabilities
  // -----------------------------------------------------------------------

  getCapabilities(modelId?: string): CapabilityMap {
    // Check for explicit overrides first
    if (modelId && this.capabilityOverrides.has(modelId)) {
      return { ...this.capabilityOverrides.get(modelId)! };
    }

    // Derive capabilities from ModelCatalogEntry.supports & metadata
    const model = modelId
      ? this.models.find((m) => m.modelId === modelId)
      : this.models[0];

    if (!model) return defaultCapabilities();

    const caps = defaultCapabilities();
    caps.coding = model.supports.code;
    caps.tool_calling = model.supports.tools;
    caps.structured_output = model.supports.structuredOutput;
    caps.vision = model.supports.vision;
    caps.long_context = model.contextWindowTokens >= 30_000;
    caps.fast_response = model.latencyMs < 200;
    caps.low_cost =
      model.inputCostPerMillion <= 0.1 && model.outputCostPerMillion <= 0.4;
    caps.high_quality = model.qualityScore >= 0.85;
    caps.reasoning = model.qualityScore >= 0.8 && model.supports.code;
    caps.research = model.taskTypes.includes("research");
    // image_generation and web_search remain false for mock providers
    return caps;
  }

  // -----------------------------------------------------------------------
  // Phase 2.2 — Token Estimation
  // -----------------------------------------------------------------------

  estimateTokens(text: string): number {
    // Simple BPE-like estimation: ~4 chars per token for English, ~2 for Arabic/CJK.
    // This is a mock — real providers will use their own tokenizer.
    if (!text || text.length === 0) return 0;
    const charCount = text.length;
    // Rough heuristic: average 3.5 chars per token across mixed content
    return Math.max(1, Math.ceil(charCount / 3.5));
  }

  // -----------------------------------------------------------------------
  // Phase 2.2 — Quota
  // -----------------------------------------------------------------------

  getQuota(): Quota {
    const q = this.account.quota;
    if (!q) {
      return {
        unit: "tokens",
        source: "UNKNOWN",
        confidence: "unknown",
        observedAt: new Date().toISOString(),
      };
    }
    return {
      remaining: q.tpmRemaining,
      limit: q.tpmLimit,
      resetAt: q.resetAt,
      unit: "tokens",
      source: q.source === "mock" ? "ESTIMATED" : "OBSERVED",
      confidence: q.confidence,
      observedAt: q.capturedAt,
    };
  }

  // -----------------------------------------------------------------------
  // Phase 2.2 — Health Check
  // -----------------------------------------------------------------------

  healthCheck(_optInRealRequest?: boolean): ProviderHealth {
    const now = new Date().toISOString();

    if (this.unavailable) {
      return {
        status: "UNAVAILABLE",
        latencyMs: 0,
        checkedAt: now,
        reason: `Provider ${this.providerId} is marked as unavailable.`,
      };
    }

    // Check if any model is available
    const hasAvailableModel = this.models.some((m) => m.available);
    if (!hasAvailableModel) {
      return {
        status: "UNAVAILABLE",
        latencyMs: 0,
        checkedAt: now,
        reason: "No available models.",
      };
    }

    // Check quota
    const q = this.account.quota;
    if (q && q.tpmRemaining <= 0 && q.rpmRemaining <= 0) {
      return {
        status: "DEGRADED",
        latencyMs: 0,
        checkedAt: now,
        reason: "Quota exhausted.",
      };
    }

    // Average latency across models as simulated ping
    const avgLatency =
      this.models.reduce((sum, m) => sum + m.latencyMs, 0) / this.models.length;
    return {
      status: "AVAILABLE",
      latencyMs: Math.round(avgLatency),
      checkedAt: now,
    };
  }

  // -----------------------------------------------------------------------
  // Phase 2.2 — Execute (unified)
  // -----------------------------------------------------------------------

  execute(request: CompletionRequest): ProviderExecutionResult {
    const now = new Date().toISOString();
    const startMs = Date.now();
    this.lastRequest = request;

    try {
      if (!this.account.enabled) {
        return {
          success: false,
          content: "",
          providerId: this.providerId,
          modelId: request.modelId,
          usage: this.zeroUsage(now),
          latencyMs: 0,
          finishReason: "error",
          error: { code: "POLICY_BLOCK", message: `الحساب "${this.account.accountResourceId}" معطّل ولا يمكنه التنفيذ.` },
        };
      }

      if (this.nextToolCalls && this.nextToolCalls.length > 0) {
        const toolCalls = this.nextToolCalls;
        this.nextToolCalls = null;
        return {
          success: true,
          content: "",
          providerId: this.providerId,
          modelId: request.modelId,
          usage: this.zeroUsage(now),
          latencyMs: 0,
          finishReason: "tool_calls",
          toolCalls,
        };
      }

      if (request.toolHistory && request.toolHistory.length > 0) {
        const applied = request.toolHistory.filter((m) => m.role === "tool").length;
        const content = `Mock tool loop result for ${request.nodeId} (${applied} tool result${applied === 1 ? "" : "s"} applied)`;
        return {
          success: true,
          content,
          providerId: this.providerId,
          modelId: request.modelId,
          usage: this.zeroUsage(now),
          latencyMs: 0,
          finishReason: "stop",
        };
      }

      // Delegate to the existing complete() logic for consistency
      const result = this.complete({
        taskId: request.taskId,
        nodeId: request.nodeId,
        modelId: request.modelId,
        inputTokens: request.inputTokens,
        outputTokens: request.outputTokens,
      });

      const latency = result.latencyMs;
      const usage: Usage = {
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        totalTokens: result.inputTokens + result.outputTokens,
        timestamp: now,
        source: "ESTIMATED",
      };

      const metadata: Record<string, unknown> = {};
      if (this.nextRateLimitHeaders) {
        metadata.rateLimitHeaders = { ...this.nextRateLimitHeaders };
        this.nextRateLimitHeaders = null;
      }

      let content: string = result.text;
      if (request.outputSchema) {
        try {
          content = JSON.stringify({ result: result.text });
        } catch {
          content = result.text;
        }
      }

      return {
        success: true,
        content,
        providerId: this.providerId,
        modelId: result.modelId,
        usage,
        latencyMs: latency,
        finishReason: "stop",
        metadata,
      };
    } catch (error) {
      const errorClass = this.classifyError(error);
      const latency = Date.now() - startMs;
      const msg = error instanceof Error ? error.message : String(error);
      return {
        success: false,
        content: "",
        providerId: this.providerId,
        modelId: request.modelId,
        usage: this.zeroUsage(now),
        latencyMs: latency,
        finishReason: "error",
        error: {
          code: errorClass,
          message: msg,
        },
      };
    }
  }

  async stream(request: CompletionRequest, onEvent: (event: StreamEvent) => void): Promise<ProviderStreamResult> {
    const now = new Date().toISOString();
    const startMs = Date.now();
    const result = await this.execute(request);
    if (result.success) {
      onEvent({ kind: "delta", text: result.content });
      onEvent({ kind: "finish", usage: result.usage, finishReason: result.finishReason });
      return {
        success: true,
        content: result.content,
        usage: result.usage,
        latencyMs: Date.now() - startMs,
        finishReason: result.finishReason,
        metadata: result.metadata,
      };
    }
    const code = result.error?.code ?? "UNKNOWN_ERROR";
    const message = result.error?.message ?? "provider_failure";
    onEvent({ kind: "error", code, message });
    return {
      success: false,
      content: "",
      usage: this.zeroUsage(now),
      latencyMs: Date.now() - startMs,
      finishReason: "error",
      error: { code, message },
    };
  }

  private zeroUsage(timestamp: string): Usage {
    return { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp, source: "ESTIMATED" };
  }

  // -----------------------------------------------------------------------
  // Phase 1 — complete() (backward compatible)
  // -----------------------------------------------------------------------

  complete(request: MockCompletionRequest): MockCompletionResult {
    if (this.unavailable || this.failNext) {
      this.failNext = false;
      throw new Error(`provider_unavailable:${this.providerId}`);
    }

    if (this.timeoutNext) {
      this.timeoutNext = false;
      throw new Error(`provider_timeout:${this.providerId}`);
    }

    if (this.malformedNext) {
      this.malformedNext = false;
      throw new Error(`provider_malformed_response:${this.providerId}`);
    }

    const model = this.models.find((item) => item.modelId === request.modelId);
    if (!model || !model.available)
      throw new Error(`model_unavailable:${request.modelId}`);

    if (!this.account.enabled)
      throw new Error(`policy_block:${this.account.accountResourceId}`);

    const totalTokens = request.inputTokens + request.outputTokens;
    if (!hasQuota(this.account, totalTokens))
      throw new Error(`quota_exhausted:${this.account.accountResourceId}`);

    this.account = consumeQuota(this.account, totalTokens);

    return {
      providerId: this.providerId,
      modelId: request.modelId,
      text: `Mock result for ${request.nodeId}`,
      inputTokens: request.inputTokens,
      outputTokens: request.outputTokens,
      latencyMs: model.latencyMs,
    };
  }

  // -----------------------------------------------------------------------
  // Phase 2.2 — Error Classification
  // -----------------------------------------------------------------------

  classifyError(error: unknown): ProviderErrorClass {
    const msg = error instanceof Error ? error.message : String(error);

    if (msg.includes("provider_unavailable")) return "PROVIDER_ERROR";
    if (msg.includes("provider_timeout")) return "TIMEOUT";
    if (msg.includes("provider_malformed_response")) return "MALFORMED_RESPONSE";
    if (msg.includes("model_unavailable")) return "MODEL_UNAVAILABLE";
    if (msg.includes("quota_exhausted")) return "QUOTA_EXHAUSTED";
    if (msg.includes("rate_limit") || msg.includes("429")) return "RATE_LIMIT";
    if (msg.includes("auth") || msg.includes("401") || msg.includes("403"))
      return "AUTH_ERROR";
    if (msg.includes("network") || msg.includes("ECONNREFUSED"))
      return "NETWORK_ERROR";
    if (msg.includes("context_too_large") || msg.includes("token limit"))
      return "CONTEXT_TOO_LARGE";
    if (msg.includes("invalid_request") || msg.includes("400"))
      return "INVALID_REQUEST";
    if (msg.includes("policy_block") || msg.includes("PROHIBITED"))
      return "POLICY_BLOCK";

    return "UNKNOWN_ERROR";
  }
}
