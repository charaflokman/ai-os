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
import { getOpenRouterModelConfig, getOpenRouterModelConfigs, toModelCatalogEntry } from "./openrouterModels.ts";

const DEFAULT_MAX_TOKENS = 1024;

export interface OpenRouterKeyInfo {
  credits: number;
  limit: number;
  usage: number;
  fetchedAt: string;
}

interface OpenRouterErrorBody {
  error?: { message?: string; code?: string };
}

/**
 * OpenRouterProvider — multi-model gateway adapter (Phase 2.9).
 *
 * OpenAI-compatible Chat Completions endpoint plus the key-info balance
 * endpoint (GET /api/v1/key). Credentials come from the environment only
 * (OPENROUTER_API_KEY) and are never logged.
 */
export class OpenRouterProvider implements ProviderAdapter {
  public readonly providerId: string;
  public readonly providerKind: ProviderKind = "openrouter";
  private account: AccountResource;
  private readonly modelIds: string[];
  private readonly apiKey: string | null;
  /** Phase 17 — OAuth-derived key source (user-controlled OpenRouter key from
   *  the SecretStore). When present it overrides the env-backed key. */
  private readonly keyProvider: (() => Promise<string | null>) | null;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private cachedHealth: { status: ProviderHealth; expiresAt: number } | null = null;
  private keyInfo: OpenRouterKeyInfo | null = null;

  constructor(
    providerId: string,
    apiKey: string | null,
    account: AccountResource,
    modelIds: string[],
    fetchImpl: typeof fetch = fetch,
    baseUrl = "https://openrouter.ai/api/v1",
    keyProvider: (() => Promise<string | null>) | null = null
  ) {
    this.providerId = providerId;
    this.account = account;
    this.modelIds = modelIds;
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl;
    this.keyProvider = keyProvider;
  }

  /** True when a credential source exists (env key or OAuth key provider). */
  private hasCredentialSource(): boolean {
    return this.apiKey !== null || this.keyProvider !== null;
  }

  private async resolveKey(): Promise<string> {
    if (this.keyProvider) {
      const key = await this.keyProvider();
      if (key) return key;
      throw new Error(`AUTH_ERROR:${this.providerId}:OPENROUTER_KEY غير متوفر (توكن OAuth محذوف أو مفقود).`);
    }
    if (!this.apiKey) {
      throw new Error(`AUTH_ERROR:${this.providerId}:OPENROUTER_API_KEY غير موجود.`);
    }
    return this.apiKey;
  }

  listModels(): ModelCatalogEntry[] {
    return getOpenRouterModelConfigs()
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
    const config = modelId ? getOpenRouterModelConfig(modelId) : getOpenRouterModelConfigs()[0];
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
    caps.fast_response = config.latencyMs < 700;
    caps.high_quality = config.qualityScore >= 0.88;
    caps.low_cost = config.inputCostPerMillion <= 0.5 && config.outputCostPerMillion <= 1.0;
    return caps;
  }

  estimateTokens(text: string): number | Promise<number> {
    if (!text || text.length === 0) return 0;
    return Math.max(1, Math.ceil(text.length / 3.5));
  }

  async countTokens(text: string, _modelId?: string): Promise<{ totalTokens: number; source: QuotaSource }> {
    // No public token-counting endpoint; use the deterministic local estimator.
    return { totalTokens: await this.estimateTokens(text), source: "ESTIMATED" };
  }

  /**
   * Refresh the credit balance from GET /api/v1/key (PROVIDER_REPORTED).
   * Network-dependent; never called implicitly by routing.
   */
  async refreshKeyInfo(): Promise<OpenRouterKeyInfo | null> {
    if (!this.hasCredentialSource() || !this.account.enabled) return null;
    const key = await this.resolveKey().catch(() => null);
    if (!key) return null;
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/key`, {
        method: "GET",
        headers: { "authorization": `Bearer ${key}` },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      const text = await response.text();
      let json: { data?: { credits?: number; limit?: number; usage?: number } } | null = null;
      try {
        json = JSON.parse(text) as typeof json;
      } catch {
        json = null;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = json?.data;
      if (typeof data?.credits !== "number") return null;
      this.keyInfo = {
        credits: data.credits,
        limit: typeof data.limit === "number" ? data.limit : 0,
        usage: typeof data.usage === "number" ? data.usage : 0,
        fetchedAt: new Date().toISOString(),
      };
      return this.keyInfo;
    } catch {
      return null;
    }
  }

  getQuota(): Quota {
    const now = new Date().toISOString();
    if (this.keyInfo) {
      return {
        remaining: this.keyInfo.credits,
        limit: this.keyInfo.limit > 0 ? this.keyInfo.limit : undefined,
        unit: "usd",
        source: "PROVIDER_REPORTED",
        confidence: "high",
        observedAt: this.keyInfo.fetchedAt,
      };
    }
    if (!this.hasCredentialSource()) {
      return { unit: "usd", source: "UNKNOWN", confidence: "unknown", observedAt: now };
    }
    const q = this.account.quota;
    if (!q) {
      return { unit: "usd", source: "UNKNOWN", confidence: "unknown", observedAt: now };
    }
    return {
      remaining: q.creditsRemaining ?? undefined,
      limit: undefined,
      unit: "usd",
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

    if (!this.hasCredentialSource()) {
      return {
        status: "UNAVAILABLE",
        latencyMs: 0,
        checkedAt: now,
        reason: `OPENROUTER_API_KEY غير موجود للمزوّد ${this.providerId}.`,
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
      const info = await this.refreshKeyInfo();
      const latency = Date.now() - start;
      const status: ProviderHealth["status"] = info ? (info.credits > 0 ? "AVAILABLE" : "DEGRADED") : "DEGRADED";
      const result: ProviderHealth = {
        status,
        latencyMs: latency,
        checkedAt: now,
        reason: info && info.credits <= 0 ? "الرصيد منخفض أو منتهٍ (وفق GET /api/v1/key)." : undefined,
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

      const key = await this.resolveKey();
      const modelId = request.modelId || this.modelIds[0] || "meta-llama/llama-3.3-70b-instruct";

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
        max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
      };
      if (request.temperature !== undefined) body.temperature = request.temperature;
      if (request.outputSchema) body.response_format = { type: "json_object" };
      if (request.tools && request.tools.length > 0) {
        body.tools = request.tools.map((tool) => ({
          type: "function",
          function: { name: tool.name, description: tool.description, parameters: tool.argsSchema },
        }));
        body.tool_choice = "auto";
      }

      const { json, rateLimitHeaders, retryAfterSeconds } = await this.postJsonWithHeaders("/chat/completions", body, {
        "authorization": `Bearer ${key}`,
        "content-type": "application/json",
      }, request.signal);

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
      if (retryAfterSeconds !== undefined) metadata.retryAfterSeconds = retryAfterSeconds;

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
    const details = u?.completion_tokens_details as { reasoning_tokens?: number } | undefined;
    const reasoningTokens = typeof details?.reasoning_tokens === "number" ? details.reasoning_tokens : undefined;
    return {
      inputTokens,
      outputTokens,
      totalTokens,
      reasoningTokens,
      timestamp,
      source: "PROVIDER_REPORTED",
    };
  }

  private mapFinishReason(json: { choices?: Array<{ finish_reason?: string }> }): ProviderExecutionResult["finishReason"] {
    const reason = json.choices?.[0]?.finish_reason;
    if (reason === "length") return "length";
    if (reason === "tool_calls") return "tool_calls";
    if (reason === "content_filter") return "content_filter";
    if (reason === "stop") return "stop";
    return "error";
  }

  complete(request: MockCompletionRequest): MockCompletionResult {
    const model = this.listModels().find((m) => m.modelId === request.modelId);
    if (!model) throw new Error(`model_unavailable:${request.modelId}`);
    return {
      providerId: this.providerId,
      modelId: request.modelId,
      text: `[OpenRouter result for ${request.nodeId}]`,
      inputTokens: request.inputTokens,
      outputTokens: request.outputTokens,
      latencyMs: model.latencyMs,
    };
  }

  classifyError(error: unknown): ProviderErrorClass {
    const msg = error instanceof Error ? error.message : String(error);
    const errObj = error as Record<string, unknown> | null;
    const body = errObj?.body as OpenRouterErrorBody | undefined;
    const bodyMessage = body?.error?.message ?? "";
    const bodyCode = body?.error?.code ?? "";
    const combined = `${msg} ${bodyMessage} ${bodyCode}`;

    if (errObj && typeof errObj.status === "number") {
      const status = errObj.status as number;
      if (status === 400) {
        if (/context|maximum context length/iu.test(combined)) return "CONTEXT_TOO_LARGE";
        return "INVALID_REQUEST";
      }
      if (status === 401 || status === 403) return "AUTH_ERROR";
      if (status === 402) return "QUOTA_EXHAUSTED";
      if (status === 404) return "MODEL_UNAVAILABLE";
      if (status === 408) return "TIMEOUT";
      if (status === 429) return "RATE_LIMIT";
      if (status >= 500 && status <= 504) return "PROVIDER_ERROR";
    }

    if (/no credits|insufficient credits|402|QUOTA_EXHAUSTED|quota_exhausted|billing/iu.test(combined)) return "QUOTA_EXHAUSTED";
    if (/rate.?limit|429/iu.test(combined)) return "RATE_LIMIT";
    if (/context|maximum context length/iu.test(combined)) return "CONTEXT_TOO_LARGE";
    if (/invalid api key|authentication|AUTH_ERROR|unauthorized/iu.test(combined)) return "AUTH_ERROR";
    if (/model.?not.?found|MODEL_UNAVAILABLE|model_unavailable/iu.test(combined)) return "MODEL_UNAVAILABLE";
    if (/timeout|ETIMEDOUT|DeadlineExceeded|aborted/iu.test(combined)) return "TIMEOUT";
    if (/ECONNREFUSED|ENOTFOUND|ECONNRESET|network|fetch failed/iu.test(combined)) return "NETWORK_ERROR";
    if (/malformed/iu.test(combined)) return "MALFORMED_RESPONSE";
    if (/policy|blocked|PROHIBITED/iu.test(combined)) return "POLICY_BLOCK";
    if (/InternalServerError|PROVIDER_ERROR/iu.test(combined)) return "PROVIDER_ERROR";
    if (/invalid_request/iu.test(combined)) return "INVALID_REQUEST";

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
  ): Promise<{ json: Record<string, unknown>; rateLimitHeaders: Record<string, string> | null; retryAfterSeconds?: number }> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
    });

    const rateLimitHeaders = collectRateLimitHeaders(response.headers);
    const retryAfterSeconds = parseRetryAfter(response.headers);

    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }

    if (!response.ok) {
      const message = json?.error && typeof json.error === "object"
        ? String((json.error as OpenRouterErrorBody["error"])?.message ?? `HTTP ${response.status}`)
        : `HTTP ${response.status}`;
      const error = new Error(message) as Error & { status?: number; body?: unknown };
      error.status = response.status;
      error.body = json;
      throw error;
    }

    return { json: json ?? {}, rateLimitHeaders, retryAfterSeconds };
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
    const key = await this.resolveKey();
    const modelId = request.modelId || this.modelIds[0] || "meta-llama/llama-3.3-70b-instruct";

    const messages: Array<Record<string, unknown>> = [];
    if (request.systemPrompt) messages.push({ role: "system", content: request.systemPrompt });
    messages.push({ role: "user", content: request.prompt ?? "Hello" });

    const body: Record<string, unknown> = { model: modelId, messages, max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS, stream: true };
    if (request.temperature !== undefined) body.temperature = request.temperature;

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "authorization": `Bearer ${key}`, "content-type": "application/json" },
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
      const retryAfterSeconds = parseRetryAfter(response.headers);

      let content = "";
      let finishReason: ProviderExecutionResult["finishReason"] = "stop";
      let usage: Usage = emptyUsage(now);

      for await (const event of parseSseStream(response.body)) {
        if (!event.data || event.data === "[DONE]") continue;
        let chunk: Record<string, unknown>;
        try {
          chunk = JSON.parse(event.data) as Record<string, unknown>;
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

      const metadata: Record<string, unknown> = {};
      if (rateLimitHeaders) metadata.rateLimitHeaders = rateLimitHeaders;
      if (retryAfterSeconds !== undefined) metadata.retryAfterSeconds = retryAfterSeconds;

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

function parseRetryAfter(headers: Headers): number | undefined {
  const raw = headers.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw.trim());
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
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
