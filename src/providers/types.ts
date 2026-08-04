/**
 * Phase 2.2 — Provider Abstraction Layer Types
 *
 * Provider-agnostic interfaces that allow any AI provider
 * (Gemini, Anthropic, OpenAI, OpenRouter, Local) to be integrated
 * without modifying Router or Executor.
 */

import type { AccountResource, ModelCatalogEntry, ProviderKind } from "../core/types.ts";
import type { JsonSchema } from "../core/schema.ts";
import type { ToolCall, ToolDefinition, ToolMessage } from "../core/tools.ts";

// ---------------------------------------------------------------------------
// Capability System
// ---------------------------------------------------------------------------

/** Provider/model capability map — extensible boolean flags. */
export interface CapabilityMap {
  reasoning: boolean;
  coding: boolean;
  research: boolean;
  long_context: boolean;
  structured_output: boolean;
  tool_calling: boolean;
  vision: boolean;
  image_generation: boolean;
  web_search: boolean;
  fast_response: boolean;
  low_cost: boolean;
  high_quality: boolean;
}

/** Default capability map with all flags set to false. */
export function defaultCapabilities(): CapabilityMap {
  return {
    reasoning: false,
    coding: false,
    research: false,
    long_context: false,
    structured_output: false,
    tool_calling: false,
    vision: false,
    image_generation: false,
    web_search: false,
    fast_response: false,
    low_cost: false,
    high_quality: false,
  };
}

// ---------------------------------------------------------------------------
// Provider Error Classification
// ---------------------------------------------------------------------------

/** Unified error classification across all providers. */
export type ProviderErrorClass =
  | "AUTH_ERROR"
  | "RATE_LIMIT"
  | "QUOTA_EXHAUSTED"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "INVALID_REQUEST"
  | "MODEL_UNAVAILABLE"
  | "CONTEXT_TOO_LARGE"
  | "MALFORMED_RESPONSE"
  | "POLICY_BLOCK"
  | "PROVIDER_ERROR"
  | "UNKNOWN_ERROR";

// ---------------------------------------------------------------------------
// Quota Source
// ---------------------------------------------------------------------------

/** How quota information was obtained. */
export type QuotaSource =
  | "ESTIMATED"
  | "OBSERVED"
  | "PROVIDER_REPORTED"
  | "UNKNOWN";

// ---------------------------------------------------------------------------
// Usage Model
// ---------------------------------------------------------------------------

/** Unified token usage report from a completion. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens?: number;
  reasoningTokens?: number;
  timestamp: string;
  source: QuotaSource;
}

// ---------------------------------------------------------------------------
// Quota Model
// ---------------------------------------------------------------------------

/** Unified provider quota information. */
export interface Quota {
  remaining?: number;
  limit?: number;
  resetAt?: string;
  unit: "tokens" | "requests" | "usd";
  source: QuotaSource;
  confidence: "low" | "medium" | "high" | "unknown";
  observedAt: string;
}

// ---------------------------------------------------------------------------
// Provider Health
// ---------------------------------------------------------------------------

/** Provider health status. */
export type HealthStatus = "AVAILABLE" | "DEGRADED" | "UNAVAILABLE" | "UNKNOWN";

/** Result of a provider health check. */
export interface ProviderHealth {
  status: HealthStatus;
  latencyMs: number;
  checkedAt: string;
  reason?: string;
}

// ---------------------------------------------------------------------------
// Execution Result (Provider-level)
// ---------------------------------------------------------------------------

/** Finish reason from a provider completion. */
export type FinishReason = "stop" | "length" | "tool_calls" | "content_filter" | "error";

/** Unified execution result from any provider. */
export interface ProviderExecutionResult {
  success: boolean;
  content: string;
  providerId: string;
  modelId: string;
  usage: Usage;
  latencyMs: number;
  finishReason: FinishReason;
  error?: {
    code: ProviderErrorClass;
    message: string;
    raw?: unknown;
  };
  /** Tool calls requested by the model (finishReason "tool_calls"). */
  toolCalls?: ToolCall[];
  metadata?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Streaming (real, not simulated)
// ---------------------------------------------------------------------------

/** Events emitted by ProviderAdapter.stream(). */
export interface StreamEvent {
  kind: "delta" | "finish" | "error";
  text?: string;
  usage?: Usage;
  finishReason?: FinishReason;
  code?: ProviderErrorClass;
  message?: string;
}

/** Unified result of a streaming completion. */
export interface ProviderStreamResult {
  success: boolean;
  content: string;
  usage: Usage;
  latencyMs: number;
  finishReason: FinishReason;
  error?: {
    code: ProviderErrorClass;
    message: string;
  };
  /**
   * Transport-level observations from the streaming response.
   * Mirrors ProviderExecutionResult.metadata: `rateLimitHeaders` and
   * `retryAfterSeconds` (when the transport exposes response headers) flow
   * through the executor into quota reconciliation, exactly like the execute path.
   */
  metadata?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Completion Request (provider-agnostic)
// ---------------------------------------------------------------------------

/** Provider-agnostic completion request. */
export interface CompletionRequest {
  taskId: string;
  nodeId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  prompt?: string;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  tools?: ToolDefinition[];
  metadata?: Record<string, unknown>;
  /** Structured output schema. Providers with native support map it to their
   * JSON mode (response_format / responseSchema / format); others receive the
   * schema via the system prompt only. */
  outputSchema?: JsonSchema | null;
  /** Conversation history produced by a tool loop (assistant calls + results). */
  toolHistory?: ToolMessage[];
  /** Optional caller-provided cancellation signal. */
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Legacy types re-exported for backward compatibility
// ---------------------------------------------------------------------------

/** Phase 1 completion request — retained for backward compatibility. */
export interface MockCompletionRequest {
  taskId: string;
  nodeId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
}

/** Phase 1 completion result — retained for backward compatibility. */
export interface MockCompletionResult {
  providerId: string;
  modelId: string;
  text: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

// ---------------------------------------------------------------------------
// Provider Adapter Interface
// ---------------------------------------------------------------------------

/**
 * Unified provider adapter interface.
 *
 * Implementations MUST support the full Phase 2.2 interface.
 * For backward compatibility, the Phase 1 `complete()` method is retained
 * alongside the new `execute()` method.
 */
export interface ProviderAdapter {
  /** Unique provider identifier (e.g., "openai", "mock-openai"). */
  readonly providerId: string;

  /** Provider kind classification. */
  readonly providerKind: ProviderKind;

  /** List all models available through this provider. */
  listModels(): ModelCatalogEntry[];

  /** Return the account resource associated with this provider. */
  getAccount(): AccountResource;

  /**
   * Apply an authoritative account snapshot from the system registry.
   * Optional — providers that implement this stay in sync with registry-level
   * changes (e.g., enable/disable) without being reconstructed. Providers
   * without this method keep their construction-time snapshot and are gated
   * exclusively by the router/registry layer.
   */
  syncAccount?(account: AccountResource): void;

  /** Return the capabilities of a specific model, or the provider's default capabilities. */
  getCapabilities(modelId?: string): CapabilityMap;

  /** Estimate token count for the given text. May return synchronously or asynchronously. */
  estimateTokens(text: string): number | Promise<number>;

  /**
   * Optional real token counting using the provider's official counting mechanism.
   * When the provider reports the count, `source` is "PROVIDER_REPORTED";
   * otherwise the count falls back to the local estimator and `source` is "ESTIMATED".
   * Providers that do not implement this method fall back to estimateTokens().
   */
  countTokens?(text: string, modelId?: string): Promise<{ totalTokens: number; source: QuotaSource }>;

  /** Return current quota information. */
  getQuota(): Quota;

  /**
   * Perform a health check on this provider.
   * @param optInRealRequest If true, a real lightweight request may be sent to verify health (use judiciously to avoid wasting quota).
   * May return synchronously or asynchronously.
   */
  healthCheck(optInRealRequest?: boolean): ProviderHealth | Promise<ProviderHealth>;

  /**
   * Execute a completion request and return a unified result.
   * This is the Phase 2.2+ preferred method.
   * May return synchronously (MockProvider) or asynchronously (real providers).
   */
  execute(request: CompletionRequest): ProviderExecutionResult | Promise<ProviderExecutionResult>;

  /**
   * Stream a completion (Phase 3.1). Optional — providers without a native
   * streaming path omit it and the executor falls back to execute().
   * Emits delta/finish/error events; returns the aggregated result.
   */
  stream?(request: CompletionRequest, onEvent: (event: StreamEvent) => void): Promise<ProviderStreamResult>;

  /**
   * Phase 1 backward-compatible completion method.
   * Retained so existing Router and Executor code continues to work.
   */
  complete(request: MockCompletionRequest): MockCompletionResult;

  /**
   * Classify an error into a ProviderErrorClass.
   * Used by Router/Executor to decide retry vs fallback vs fail.
   */
  classifyError(error: unknown): ProviderErrorClass;
}
