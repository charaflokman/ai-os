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
import { getOllamaModelConfig, getOllamaModelConfigs, toModelCatalogEntry } from "./ollamaModels.ts";

const DEFAULT_MAX_TOKENS = 1024;
const DEFAULT_BASE_URL = "http://localhost:11434/v1";

/**
 * LocalOllamaProvider — local model gateway (Phase 2.9).
 *
 * OpenAI-compatible endpoint served by a local Ollama daemon
 * (http://localhost:11434/v1/chat/completions). No API key: the account uses
 * authenticationMethod "local". The daemon may be offline, so health checks
 * and executes surface NETWORK_ERROR instead of AUTH_ERROR.
 */
export class LocalOllamaProvider implements ProviderAdapter {
  public readonly providerId: string;
  public readonly providerKind: ProviderKind = "local";
  private account: AccountResource;
  private readonly modelIds: string[];
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;

  constructor(
    providerId: string,
    account: AccountResource,
    modelIds: string[],
    fetchImpl: typeof fetch = fetch,
    baseUrl = DEFAULT_BASE_URL
  ) {
    this.providerId = providerId;
    this.account = account;
    this.modelIds = modelIds;
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl;
  }

  listModels(): ModelCatalogEntry[] {
    return getOllamaModelConfigs()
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
    const config = modelId ? getOllamaModelConfig(modelId) : getOllamaModelConfigs()[0];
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
    caps.fast_response = config.latencyMs < 350;
    caps.high_quality = config.qualityScore >= 0.88;
    caps.low_cost = true;
    return caps;
  }

  estimateTokens(text: string): number | Promise<number> {
    if (!text || text.length === 0) return 0;
    return Math.max(1, Math.ceil(text.length / 3.5));
  }

  async countTokens(text: string, _modelId?: string): Promise<{ totalTokens: number; source: QuotaSource }> {
    return { totalTokens: await this.estimateTokens(text), source: "ESTIMATED" };
  }

  getQuota(): Quota {
    const now = new Date().toISOString();
    const q = this.account.quota;
    if (q) {
      return {
        remaining: q.creditsRemaining ?? undefined,
        limit: undefined,
        unit: "requests",
        source: "UNKNOWN",
        confidence: q.confidence,
        observedAt: q.capturedAt,
      };
    }
    return { unit: "requests", source: "UNKNOWN", confidence: "unknown", observedAt: now };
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

    if (!optInRealRequest) {
      return {
        status: "AVAILABLE",
        latencyMs: 0,
        checkedAt: now,
        reason: "لا يتطلب المزوّد المحلي مفاتيح. استخدم optInRealRequest لاختبار مدى وصول Ollama فعلياً.",
      };
    }

    return this.doRealHealthCheck(now);
  }

  private async doRealHealthCheck(now: string): Promise<ProviderHealth> {
    try {
      const start = Date.now();
      const response = await this.fetchImpl(`${this.baseUrl}/models`, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      const latency = Date.now() - start;
      const result: ProviderHealth = {
        status: response.ok ? "AVAILABLE" : "DEGRADED",
        latencyMs: latency,
        checkedAt: now,
        reason: response.ok ? undefined : `Ollama daemon استجاب بحالة HTTP ${response.status}.`,
      };
      return result;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        status: "UNAVAILABLE",
        latencyMs: 0,
        checkedAt: now,
        reason: `تعذر الوصول إلى Ollama (${redactSecrets(msg)}). تأكد من تشغيل ollama serve على ${this.baseUrl}.`,
      };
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

      const modelId = request.modelId || this.modelIds[0] || "llama3.2:8b";

      const messages: Array<Record<string, unknown>> = [];
      if (request.systemPrompt) {
        messages.push({ role: "system", content: request.systemPrompt });
      }
      messages.push({ role: "user", content: request.prompt ?? "Hello" });
      for (const history of request.toolHistory ?? []) {
        if (history.role === "assistant") {
          messages.push({
            role: "assistant",
            content: history.content || null,
            tool_calls: (history.toolCalls ?? []).map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            })),
          });
        } else {
          messages.push({ role: "tool", tool_call_id: history.toolCallId, content: history.content });
        }
      }

      const body: Record<string, unknown> = {
        model: modelId,
        messages,
        stream: false,
      };
      if (request.maxTokens) body.max_tokens = request.maxTokens;
      if (request.temperature !== undefined) body.temperature = request.temperature;
      if (request.outputSchema) body.format = "json";
      if (request.tools && request.tools.length > 0) {
        body.tools = request.tools.map((tool) => ({
          type: "function",
          function: { name: tool.name, description: tool.description, parameters: tool.argsSchema },
        }));
      }

      const { json, rateLimitHeaders } = await this.postJsonWithHeaders("/chat/completions", body, request.signal);

      const latency = Date.now() - startMs;
      const usage = this.extractUsage(json, request.inputTokens, now);
      const finishReason = this.mapFinishReason(json);

      const message = Array.isArray(json.choices) && json.choices.length > 0
        ? json.choices[0]?.message as Record<string, unknown> | undefined
        : undefined;

      const content = typeof message?.content === "string" ? message.content : "";

      const toolCalls = Array.isArray(message?.tool_calls)
        ? (message.tool_calls as Array<{ id?: string; function?: { name?: string; arguments?: string } }>)
          .filter((call) => call?.function)
          .map((call, index) => ({
            id: call.id ?? `call_${index}`,
            name: call.function!.name ?? "unknown",
            arguments: parseToolArguments(call.function!.arguments),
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

  private extractUsage(json: { usage?: Record<string, unknown> }, fallbackInputTokens: number, timestamp: string): Usage {
    const u = json.usage;
    const inputTokens = typeof u?.prompt_tokens === "number" ? u.prompt_tokens : fallbackInputTokens;
    const outputTokens = typeof u?.completion_tokens === "number" ? u.completion_tokens : 0;
    const totalTokens = typeof u?.total_tokens === "number" ? u.total_tokens : inputTokens + outputTokens;
    return {
      inputTokens,
      outputTokens,
      totalTokens,
      timestamp,
      source: "PROVIDER_REPORTED",
    };
  }

  private mapFinishReason(json: { choices?: Array<{ finish_reason?: string }> }): ProviderExecutionResult["finishReason"] {
    const reason = json.choices?.[0]?.finish_reason;
    if (reason === "length") return "length";
    if (reason === "tool_calls") return "tool_calls";
    if (reason === "stop") return "stop";
    return "error";
  }

  complete(request: MockCompletionRequest): MockCompletionResult {
    const model = this.listModels().find((m) => m.modelId === request.modelId);
    if (!model) throw new Error(`model_unavailable:${request.modelId}`);
    return {
      providerId: this.providerId,
      modelId: request.modelId,
      text: `[Local Ollama result for ${request.nodeId}]`,
      inputTokens: request.inputTokens,
      outputTokens: request.outputTokens,
      latencyMs: model.latencyMs,
    };
  }

  classifyError(error: unknown): ProviderErrorClass {
    const msg = error instanceof Error ? error.message : String(error);
    const errObj = error as Record<string, unknown> | null;
    const body = errObj?.body as { error?: unknown } | undefined;
    const bodyMessage = typeof body?.error === "string" ? body.error : "";
    const combined = `${msg} ${bodyMessage}`;

    if (errObj && typeof errObj.status === "number") {
      const status = errObj.status as number;
      if (status === 400) {
        if (/model .{0,40}not found|model_not_found/iu.test(combined)) return "MODEL_UNAVAILABLE";
        if (/context|context length/iu.test(combined)) return "CONTEXT_TOO_LARGE";
        return "INVALID_REQUEST";
      }
      if (status === 404) return "MODEL_UNAVAILABLE";
      if (status === 408) return "TIMEOUT";
      if (status === 429) return "RATE_LIMIT";
      if (status >= 500 && status <= 504) return "PROVIDER_ERROR";
    }

    if (/model .{0,30}not found|model_not_found|MODEL_UNAVAILABLE|model_unavailable/iu.test(combined)) return "MODEL_UNAVAILABLE";
    if (/rate.?limit|429/iu.test(combined)) return "RATE_LIMIT";
    if (/context|maximum context length/iu.test(combined)) return "CONTEXT_TOO_LARGE";
    if (/timeout|ETIMEDOUT|DeadlineExceeded/iu.test(combined)) return "TIMEOUT";
    if (/ECONNREFUSED|ENOTFOUND|ECONNRESET|Failed to fetch|network|fetch failed/iu.test(combined)) return "NETWORK_ERROR";
    if (/malformed/iu.test(combined)) return "MALFORMED_RESPONSE";
    if (/InternalServerError|PROVIDER_ERROR/iu.test(combined)) return "PROVIDER_ERROR";
    if (/invalid_request/iu.test(combined)) return "INVALID_REQUEST";

    return "UNKNOWN_ERROR";
  }

  private async postJsonWithHeaders(
    path: string,
    body: unknown,
    signal?: AbortSignal
  ): Promise<{ json: Record<string, unknown>; rateLimitHeaders: Record<string, string> | null }> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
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
      const message = json?.error && typeof json.error === "string" ? json.error : `HTTP ${response.status}`;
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
    const modelId = request.modelId || this.modelIds[0] || "llama3.2:8b";

    const messages: Array<Record<string, unknown>> = [];
    if (request.systemPrompt) messages.push({ role: "system", content: request.systemPrompt });
    messages.push({ role: "user", content: request.prompt ?? "Hello" });

    const body: Record<string, unknown> = { model: modelId, messages, stream: true };
    if (request.maxTokens) body.max_tokens = request.maxTokens;
    if (request.temperature !== undefined) body.temperature = request.temperature;

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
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

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/u);
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.trim()) continue;
            let chunk: Record<string, unknown>;
            try {
              chunk = JSON.parse(line) as Record<string, unknown>;
            } catch {
              continue;
            }
            const delta = chunk?.choices && Array.isArray(chunk.choices)
              ? chunk.choices[0]?.delta as Record<string, unknown> | undefined
              : undefined;
            if (typeof delta?.content === "string") {
              content += delta.content;
              onEvent({ kind: "delta", text: delta.content });
            }
            if (chunk.usage && typeof chunk.usage === "object") {
              usage = this.extractUsage(chunk as { usage?: Record<string, unknown> }, request.inputTokens, now);
              onEvent({ kind: "finish", usage });
            }
            if (chunk?.choices && Array.isArray(chunk.choices)) {
              const reason = chunk.choices[0]?.finish_reason as string | undefined;
              if (reason) {
                finishReason = this.mapFinishReason(chunk as { choices?: Array<{ finish_reason?: string }> });
                onEvent({ kind: "finish", finishReason });
              }
            }
          }
        }
      } finally {
        reader.releaseLock();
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

function parseToolArguments(raw: string | undefined): unknown {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function collectRateLimitHeaders(headers: Headers): Record<string, string> | null {
  const collected: Record<string, string> = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower.startsWith("x-ratelimit-")) {
      collected[lower] = redactSecrets(value);
    }
  });
  return Object.keys(collected).length > 0 ? collected : null;
}
