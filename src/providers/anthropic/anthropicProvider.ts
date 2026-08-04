import type { AccountResource, ModelCatalogEntry, ProviderKind } from "../../core/types.ts";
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
  QuotaSource,
  StreamEvent,
  Usage,
} from "../types.ts";
import { defaultCapabilities } from "../types.ts";
import { redactSecrets } from "../../core/tracing.ts";
import { parseSseStream } from "../../core/sse.ts";
import { getAnthropicModelConfig, getAnthropicModelConfigs, toModelCatalogEntry } from "./anthropicModels.ts";

const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_MAX_TOKENS = 1024;

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

interface AnthropicErrorBody {
  error?: { type?: string; message?: string };
}

/**
 * AnthropicProvider — real Claude provider adapter (Phase 2.9).
 *
 * Uses the official Messages API over fetch (no extra SDK dependency).
 * Credentials come from the environment only (ANTHROPIC_API_KEY) and are
 * never logged. HTTP errors are classified status-first, then by message.
 */
export class AnthropicProvider implements ProviderAdapter {
  public readonly providerId: string;
  public readonly providerKind: ProviderKind = "anthropic";
  private account: AccountResource;
  private readonly modelIds: string[];
  private readonly apiKey: string | null;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private cachedHealth: { status: ProviderHealth; expiresAt: number } | null = null;

  constructor(
    providerId: string,
    apiKey: string | null,
    account: AccountResource,
    modelIds: string[],
    fetchImpl: typeof fetch = fetch,
    baseUrl = "https://api.anthropic.com/v1"
  ) {
    this.providerId = providerId;
    this.account = account;
    this.modelIds = modelIds;
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl;
  }

  private ensureKey(): string {
    if (!this.apiKey) {
      throw new Error(`AUTH_ERROR:${this.providerId}:ANTHROPIC_API_KEY غير موجود.`);
    }
    return this.apiKey;
  }

  listModels(): ModelCatalogEntry[] {
    return getAnthropicModelConfigs()
      .filter((c) => this.modelIds.length === 0 || this.modelIds.includes(c.modelId))
      .map((c) => toModelCatalogEntry(c, this.providerId));
  }

  getAccount(): AccountResource {
    return {
      ...this.account,
      quota: this.account.quota ? { ...this.account.quota } : null,
      availableModels: [...this.account.availableModels],
    };
  }

  syncAccount(account: AccountResource): void {
    this.account = {
      ...account,
      quota: account.quota ? { ...account.quota } : null,
      availableModels: [...account.availableModels],
    };
  }

  getCapabilities(modelId?: string): CapabilityMap {
    const config = modelId ? getAnthropicModelConfig(modelId) : getAnthropicModelConfigs()[0];
    if (!config) return defaultCapabilities();

    const caps = defaultCapabilities();
    caps.reasoning = config.supportsReasoning;
    caps.coding = config.supportsCode;
    caps.research = config.contextWindowTokens >= 100_000;
    caps.long_context = config.contextWindowTokens >= 100_000;
    caps.structured_output = config.supportsStructuredOutput;
    caps.tool_calling = config.supportsTools;
    caps.vision = config.supportsVision;
    caps.web_search = false;
    caps.fast_response = config.latencyMs < 500;
    caps.high_quality = config.qualityScore >= 0.88;
    caps.low_cost = config.inputCostPerMillion <= 1.0 && config.outputCostPerMillion <= 5.0;
    return caps;
  }

  estimateTokens(text: string): number | Promise<number> {
    if (!text || text.length === 0) return 0;
    return Math.max(1, Math.ceil(text.length / 3.5));
  }

  async countTokens(text: string, modelId?: string): Promise<{ totalTokens: number; source: QuotaSource }> {
    if (!text || text.length === 0) return { totalTokens: 0, source: "ESTIMATED" };
    if (!this.apiKey || !this.account.enabled) {
      return { totalTokens: await this.estimateTokens(text), source: "ESTIMATED" };
    }
    try {
      const key = this.ensureKey();
      const body = await this.postJson("/messages/count_tokens", {
        model: modelId || this.modelIds[0] || "claude-3-5-sonnet",
        messages: [{ role: "user", content: text }],
      }, { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION });
      if (typeof body.input_tokens === "number" && body.input_tokens >= 0) {
        return { totalTokens: body.input_tokens, source: "PROVIDER_REPORTED" };
      }
      return { totalTokens: await this.estimateTokens(text), source: "ESTIMATED" };
    } catch {
      return { totalTokens: await this.estimateTokens(text), source: "ESTIMATED" };
    }
  }

  getQuota(): Quota {
    const now = new Date().toISOString();
    if (!this.apiKey) {
      return { unit: "tokens", source: "UNKNOWN", confidence: "unknown", observedAt: now };
    }
    const q = this.account.quota;
    if (!q) {
      return { unit: "tokens", source: "UNKNOWN", confidence: "unknown", observedAt: now };
    }
    return {
      remaining: q.tpmRemaining,
      limit: q.tpmLimit,
      resetAt: q.resetAt,
      unit: "tokens",
      source: "UNKNOWN",
      confidence: q.confidence,
      observedAt: q.capturedAt,
    };
  }

  healthCheck(optInRealRequest?: boolean): ProviderHealth | Promise<ProviderHealth> {
    const now = new Date().toISOString();

    if (!this.account.enabled) {
      return {
        status: "UNAVAILABLE",
        latencyMs: 0,
        checkedAt: now,
        reason: `الحساب "${this.account.accountResourceId}" معطّل.`,
      };
    }

    if (!this.apiKey) {
      return {
        status: "UNAVAILABLE",
        latencyMs: 0,
        checkedAt: now,
        reason: `ANTHROPIC_API_KEY غير موجود للمزوّد ${this.providerId}.`,
      };
    }

    if (optInRealRequest) {
      return this.doRealHealthCheck(now);
    }

    if (this.cachedHealth && this.cachedHealth.expiresAt > Date.now()) {
      return this.cachedHealth.status;
    }

    const result: ProviderHealth = {
      status: "AVAILABLE",
      latencyMs: 0,
      checkedAt: now,
      reason: "تم التحقق من المفتاح فقط. استخدم optInRealRequest لاختبار الاتصال الفعلي.",
    };
    this.cachedHealth = { status: result, expiresAt: Date.now() + 30_000 };
    return result;
  }

  private async doRealHealthCheck(now: string): Promise<ProviderHealth> {
    try {
      const start = Date.now();
      const body = await this.postJson("/messages/count_tokens", {
        model: this.modelIds[0] ?? "claude-3-5-sonnet",
        messages: [{ role: "user", content: "ping" }],
      }, {
        "x-api-key": this.ensureKey(),
        "anthropic-version": ANTHROPIC_VERSION,
      });
      const latency = Date.now() - start;
      const result: ProviderHealth = {
        status: body ? "AVAILABLE" : "DEGRADED",
        latencyMs: latency,
        checkedAt: now,
      };
      this.cachedHealth = { status: result, expiresAt: Date.now() + 60_000 };
      return result;
    } catch (error) {
      const classified = this.classifyError(error);
      const result: ProviderHealth = {
        status: classified === "AUTH_ERROR" || classified === "NETWORK_ERROR" ? "UNAVAILABLE" : "DEGRADED",
        latencyMs: 0,
        checkedAt: now,
        reason: redactSecrets(error instanceof Error ? error.message : String(error)),
      };
      return result;
    }
  }

  async execute(request: CompletionRequest): Promise<ProviderExecutionResult> {
    const startMs = Date.now();
    const now = new Date().toISOString();

    try {
      if (!this.account.enabled) {
        return {
          success: false,
          content: "",
          providerId: this.providerId,
          modelId: request.modelId,
          usage: emptyUsage(now),
          latencyMs: 0,
          finishReason: "error",
          error: {
            code: "POLICY_BLOCK",
            message: `الحساب "${this.account.accountResourceId}" معطّل ولا يمكنه التنفيذ.`,
          },
        };
      }

      const key = this.ensureKey();
      const modelId = request.modelId || this.modelIds[0] || "claude-3-5-sonnet";

      const body: Record<string, unknown> = {
        model: modelId,
        max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
        messages: [],
      };
      const history: Array<Record<string, unknown>> = [];
      if (request.toolHistory) {
        for (const historyMessage of request.toolHistory) {
          if (historyMessage.role === "assistant") {
            const blocks: Record<string, unknown>[] = [];
            if (historyMessage.content) {
              blocks.push({ type: "text", text: historyMessage.content });
            }
            for (const call of historyMessage.toolCalls ?? []) {
              blocks.push({
                type: "tool_use",
                id: call.id,
                name: call.name,
                input: typeof call.arguments === "string" ? { raw: call.arguments } : call.arguments ?? {},
              });
            }
            history.push({ role: "assistant", content: blocks });
          } else {
            history.push({ role: "user", content: [{ type: "tool_result", tool_use_id: historyMessage.toolCallId, content: historyMessage.content }] });
          }
        }
      }
      if (request.systemPrompt) body.system = request.systemPrompt;
      if (request.temperature !== undefined) body.temperature = request.temperature;
      if (request.outputSchema) {
        body.system = `${body.system ? `${body.system}\n\n` : ""}أعد النتيجة ككائن JSON صالح فقط، دون أي نص آخر خارج الكائن.`;
      }
      if (request.tools && request.tools.length > 0) {
        body.tools = request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: {
            type: "object",
            properties: tool.argsSchema.properties ?? {},
            required: tool.argsSchema.required ?? [],
          },
        }));
      }
      body.messages = history.length > 0 ? [...history, { role: "user", content: request.prompt ?? "Hello" }] : [{ role: "user", content: request.prompt ?? "Hello" }];

      const { json, rateLimitHeaders } = await this.postJsonWithHeaders("/messages", body, {
        "x-api-key": key,
        "anthropic-version": ANTHROPIC_VERSION,
        "content-type": "application/json",
      }, request.signal);

      const latency = Date.now() - startMs;
      const usage = this.extractUsage(json, request.inputTokens, now);
      const finishReason = this.mapStopReason(json.stop_reason);

      const content = Array.isArray(json.content)
        ? json.content.filter((part: { type?: string }) => part?.type === "text")
          .map((part: { text?: string }) => part?.text ?? "")
          .join("")
        : "";

      const toolCalls = Array.isArray(json.content)
        ? json.content
          .filter((part: { type?: string }) => part?.type === "tool_use")
          .map((part: { id?: string; name?: string; input?: unknown }) => ({
            id: part?.id ?? `call_${Math.random().toString(36).slice(2, 8)}`,
            name: part?.name ?? "unknown",
            arguments: part?.input ?? {},
          }))
        : undefined;

      const metadata: Record<string, unknown> = {};
      if (rateLimitHeaders) metadata.rateLimitHeaders = rateLimitHeaders;

      return {
        success: true,
        content,
        providerId: this.providerId,
        modelId,
        usage,
        latencyMs: latency,
        finishReason,
        toolCalls,
        metadata,
      };
    } catch (error) {
      const latency = Date.now() - startMs;
      const errorClass = this.classifyError(error);
      const msg = redactSecrets(error instanceof Error ? error.message : String(error));
      return {
        success: false,
        content: "",
        providerId: this.providerId,
        modelId: request.modelId,
        usage: emptyUsage(now),
        latencyMs: latency,
        finishReason: "error",
        error: {
          code: errorClass,
          message: msg,
          raw: error instanceof Error ? { name: error.name, message: redactSecrets(error.message) } : undefined,
        },
      };
    }
  }

  private extractUsage(json: { usage?: AnthropicUsage }, fallbackInputTokens: number, timestamp: string): Usage {
    const u = json.usage;
    const inputTokens = typeof u?.input_tokens === "number" ? u.input_tokens : fallbackInputTokens;
    const outputTokens = typeof u?.output_tokens === "number" ? u.output_tokens : 0;
    const totalTokens = inputTokens + outputTokens;
    const cacheRead = typeof u?.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : undefined;
    const cacheCreated = typeof u?.cache_creation_input_tokens === "number" ? u.cache_creation_input_tokens : undefined;
    const cachedTokens = cacheRead !== undefined || cacheCreated !== undefined
      ? (cacheRead ?? 0) + (cacheCreated ?? 0)
      : undefined;
    return {
      inputTokens,
      outputTokens,
      totalTokens,
      cachedTokens,
      timestamp,
      source: "PROVIDER_REPORTED",
    };
  }

  private mapStopReason(stopReason: string | undefined): ProviderExecutionResult["finishReason"] {
    if (stopReason === "end_turn" || stopReason === "stop_sequence") return "stop";
    if (stopReason === "max_tokens") return "length";
    if (stopReason === "tool_use") return "tool_calls";
    if (!stopReason) return "stop";
    return "error";
  }

  complete(request: MockCompletionRequest): MockCompletionResult {
    const model = this.listModels().find((m) => m.modelId === request.modelId);
    if (!model) throw new Error(`model_unavailable:${request.modelId}`);
    return {
      providerId: this.providerId,
      modelId: request.modelId,
      text: `[Anthropic result for ${request.nodeId}]`,
      inputTokens: request.inputTokens,
      outputTokens: request.outputTokens,
      latencyMs: model.latencyMs,
    };
  }

  classifyError(error: unknown): ProviderErrorClass {
    const msg = error instanceof Error ? error.message : String(error);
    const errObj = error as Record<string, unknown> | null;
    const body = errObj?.body as AnthropicErrorBody | undefined;
    const bodyMessage = body?.error?.message ?? "";
    const bodyType = body?.error?.type ?? "";
    const combined = `${msg} ${bodyMessage} ${bodyType}`;

    if (errObj && typeof errObj.status === "number") {
      const status = errObj.status as number;
      if (status === 400) {
        if (/context|too many tokens|token limit|prompt is too long/iu.test(combined)) return "CONTEXT_TOO_LARGE";
        return "INVALID_REQUEST";
      }
      if (status === 401 || status === 403) return "AUTH_ERROR";
      if (status === 404) return "MODEL_UNAVAILABLE";
      if (status === 408) return "TIMEOUT";
      if (status === 429) {
        if (/quota|exceeded|insufficient|credit/iu.test(combined)) return "QUOTA_EXHAUSTED";
        return "RATE_LIMIT";
      }
      if (status >= 500 && status <= 529) return "PROVIDER_ERROR";
    }

    if (/authentication_error|permission_error|invalid x-api-key|AUTH_ERROR/i.test(combined)) return "AUTH_ERROR";
    if (/insufficient_quota|quota_exhausted|billing/i.test(combined)) return "QUOTA_EXHAUSTED";
    if (/rate_limit_error|rate_limit|RATE_LIMIT/i.test(combined)) return "RATE_LIMIT";
    if (/context_length|too many tokens|CONTEXT_TOO_LARGE/i.test(combined)) return "CONTEXT_TOO_LARGE";
    if (/overloaded_error|overloaded|InternalServerError|PROVIDER_ERROR/i.test(combined)) return "PROVIDER_ERROR";
    if (/not_found_error|MODEL_UNAVAILABLE|model_unavailable/i.test(combined)) return "MODEL_UNAVAILABLE";
    if (/invalid_request_error|INVALID_REQUEST/i.test(combined)) return "INVALID_REQUEST";
    if (/timeout|DeadlineExceeded|aborted/i.test(combined)) return "TIMEOUT";
    if (/ECONNREFUSED|ENOTFOUND|ECONNRESET|network|fetch failed/i.test(combined)) return "NETWORK_ERROR";
    if (/malformed/i.test(combined)) return "MALFORMED_RESPONSE";
    if (/policy|blocked|PROHIBITED/i.test(combined)) return "POLICY_BLOCK";

    return "UNKNOWN_ERROR";
  }

  private async postJson(
    path: string,
    body: unknown,
    headers: Record<string, string> = {}
  ): Promise<Record<string, unknown>> {
    const { json } = await this.postJsonWithHeaders(path, body, headers);
    return json;
  }

  private async postJsonWithHeaders(
    path: string,
    body: unknown,
    headers: Record<string, string>,
    signal?: AbortSignal
  ): Promise<{ json: Record<string, unknown>; rateLimitHeaders: Record<string, string> | null }> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
    });

    const rateLimitHeaders = collectRateLimitHeaders(response.headers);

    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }

    if (!response.ok) {
      const message = json?.error && typeof json.error === "object"
        ? String((json.error as AnthropicErrorBody["error"])?.message ?? `HTTP ${response.status}`)
        : `HTTP ${response.status}`;
      const error = new Error(message) as Error & { status?: number; body?: unknown };
      error.status = response.status;
      error.body = json;
      throw error;
    }

    return { json: json ?? {}, rateLimitHeaders };
  }

  async stream(request: CompletionRequest, onEvent: (event: StreamEvent) => void): Promise<ProviderStreamResult> {
    const startMs = Date.now();
    const now = new Date().toISOString();
    if (!this.account.enabled) {
      const code = "POLICY_BLOCK";
      const message = `الحساب "${this.account.accountResourceId}" معطّل ولا يمكنه التنفيذ.`;
      onEvent({ kind: "error", code, message });
      return { success: false, content: "", usage: emptyUsage(now), latencyMs: 0, finishReason: "error", error: { code, message } };
    }
    const key = this.ensureKey();
    const modelId = request.modelId || this.modelIds[0] || "claude-3-5-sonnet";

    const body: Record<string, unknown> = {
      model: modelId,
      max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
      messages: [{ role: "user", content: request.prompt ?? "Hello" }],
      stream: true,
    };
    if (request.systemPrompt) body.system = request.systemPrompt;
    if (request.temperature !== undefined) body.temperature = request.temperature;

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/messages`, {
        method: "POST",
        headers: { ...{ "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION }, "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: request.signal ? AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
      });
      if (!response.ok || !response.body) {
        const error = new Error(`HTTP ${response.status}`) as Error & { status?: number };
        error.status = response.status;
        const code = this.classifyError(error);
        const message = redactSecrets(error.message);
        onEvent({ kind: "error", code, message });
        return { success: false, content: "", usage: emptyUsage(now), latencyMs: Date.now() - startMs, finishReason: "error", error: { code, message } };
      }

      const rateLimitHeaders = collectRateLimitHeaders(response.headers);

      let content = "";
      let finishReason: ProviderExecutionResult["finishReason"] = "stop";
      let usage: Usage = emptyUsage(now);

      for await (const event of parseSseStream(response.body)) {
        if (!event.data) continue;
        let chunk: Record<string, unknown>;
        try {
          chunk = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (chunk.type === "content_block_delta" && typeof chunk.delta === "object") {
          const delta = chunk.delta as { type?: string; text?: string };
          if (delta.type === "text_delta" && typeof delta.text === "string") {
            content += delta.text;
            onEvent({ kind: "delta", text: delta.text });
          }
        }
        if (chunk.type === "message_delta" && typeof chunk.delta === "object") {
          const delta = chunk.delta as { stop_reason?: string; usage?: AnthropicUsage };
          if (delta.stop_reason) {
            finishReason = this.mapStopReason(delta.stop_reason);
            onEvent({ kind: "finish", finishReason });
          }
          if (delta.usage) {
            usage = this.extractUsage({ usage: delta.usage }, request.inputTokens, now);
            onEvent({ kind: "finish", usage });
          }
        }
      }

      const metadata: Record<string, unknown> = {};
      if (rateLimitHeaders) metadata.rateLimitHeaders = rateLimitHeaders;

      return { success: true, content, usage, latencyMs: Date.now() - startMs, finishReason, metadata };
    } catch (error) {
      const code = this.classifyError(error);
      const message = redactSecrets(error instanceof Error ? error.message : String(error));
      onEvent({ kind: "error", code, message });
      return { success: false, content: "", usage: emptyUsage(now), latencyMs: Date.now() - startMs, finishReason: "error", error: { code, message } };
    }
  }
}

function emptyUsage(timestamp: string): Usage {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp, source: "ESTIMATED" };
}

function collectRateLimitHeaders(headers: Headers): Record<string, string> | null {
  const collected: Record<string, string> = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower.startsWith("anthropic-ratelimit-") || lower.startsWith("x-ratelimit-")) {
      collected[lower] = redactSecrets(value);
    }
  });
  return Object.keys(collected).length > 0 ? collected : null;
}
