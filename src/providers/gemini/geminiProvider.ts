import { GoogleGenAI } from "@google/genai";
import process from "node:process";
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
import type { ToolCall } from "../../core/tools.ts";
import { defaultCapabilities } from "../types.ts";
import { redactSecrets } from "../../core/tracing.ts";
import { getGeminiModelConfig, getGeminiModelConfigs, toModelCatalogEntry } from "./geminiModels.ts";

export class GeminiProvider implements ProviderAdapter {
  public readonly providerId: string;
  public readonly providerKind: ProviderKind;
  private account: AccountResource;
  private readonly modelIds: string[];
  private readonly apiKey: string | null;
  private client: GoogleGenAI | null = null;
  private cachedHealth: { status: ProviderHealth; expiresAt: number } | null = null;

  constructor(providerId: string, apiKey: string | null, account: AccountResource, modelIds: string[]) {
    this.providerId = providerId;
    this.providerKind = "google_gemini";
    this.account = account;
    this.modelIds = modelIds;
    this.apiKey = apiKey;
    if (apiKey) {
      this.client = new GoogleGenAI({ apiKey });
    }
  }

  private ensureClient(): GoogleGenAI {
    if (!this.client) {
      throw new Error(`AUTH_ERROR:${this.providerId}:GEMINI_API_KEY غير موجود.`);
    }
    return this.client;
  }

  listModels(): ModelCatalogEntry[] {
    return getGeminiModelConfigs()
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
    const config = modelId ? getGeminiModelConfig(modelId) : getGeminiModelConfigs()[0];
    if (!config) return defaultCapabilities();

    const caps = defaultCapabilities();
    caps.reasoning = config.qualityScore >= 0.85;
    caps.coding = config.supportsCode;
    caps.research = config.contextWindowTokens >= 100_000;
    caps.long_context = config.contextWindowTokens >= 100_000;
    caps.structured_output = config.supportsStructuredOutput;
    caps.tool_calling = config.supportsTools;
    caps.vision = config.supportsVision;
    caps.web_search = config.supportsSearchGrounding;
    caps.fast_response = config.latencyMs < 700;
    caps.high_quality = config.qualityScore >= 0.88;
    caps.low_cost = config.inputCostPerMillion <= 0.2 && config.outputCostPerMillion <= 0.6;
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
      const client = this.ensureClient();
      const model = modelId || this.modelIds[0] || "gemini-2.5-flash";
      const response = await client.models.countTokens({ model, contents: text });
      if (typeof response.totalTokens === "number" && response.totalTokens > 0) {
        return { totalTokens: response.totalTokens, source: "PROVIDER_REPORTED" };
      }
      return { totalTokens: await this.estimateTokens(text), source: "ESTIMATED" };
    } catch (error) {
      this.classifyError(error);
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
        reason: `GEMINI_API_KEY غير موجود للمزوّد ${this.providerId}.`,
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
      const client = this.ensureClient();
      const response = await client.models.countTokens({
        model: this.modelIds[0] ?? "gemini-2.5-flash",
        contents: "ping",
      });
      const latency = Date.now() - start;
      const result: ProviderHealth = {
        status: response ? "AVAILABLE" : "DEGRADED",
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
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            timestamp: now,
            source: "ESTIMATED",
          },
          latencyMs: 0,
          finishReason: "error",
          error: {
            code: "POLICY_BLOCK",
            message: `الحساب "${this.account.accountResourceId}" معطّل ولا يمكنه التنفيذ.`,
          },
        };
      }

      const client = this.ensureClient();
      const modelId = request.modelId || this.modelIds[0] || "gemini-2.5-flash";

      const config: Record<string, unknown> = {};
      if (request.temperature !== undefined) config.temperature = request.temperature;
      if (request.maxTokens !== undefined) config.maxOutputTokens = request.maxTokens;
      if (request.outputSchema) {
        config.responseSchema = request.outputSchema as Record<string, unknown>;
        config.responseMimeType = "application/json";
      }
      if (request.tools && request.tools.length > 0) {
        config.tools = request.tools.map((tool) => ({
          functionDeclarations: [{
            name: tool.name,
            description: tool.description,
            parameters: tool.argsSchema,
          }],
        }));
      }

      const contents: string[] = [];
      if (request.systemPrompt) {
        contents.push(`[System Instruction]\n${request.systemPrompt}\n\n${request.prompt ?? ""}`);
      } else if (request.prompt) {
        contents.push(request.prompt);
      }

      const response = await client.models.generateContent({
        model: modelId,
        contents: contents.length > 0 ? contents.join("\n") : "Hello",
        config: Object.keys(config).length > 0 ? config : undefined,
      });

      const latency = Date.now() - startMs;
      const text = response.text ?? "";

      let inputTokens = request.inputTokens;
      let outputTokens = 0;
      let totalTokens = inputTokens;
      let cachedTokens: number | undefined;
      let reasoningTokens: number | undefined;
      let source: Usage["source"] = "ESTIMATED";

      if (response.usageMetadata) {
        inputTokens = response.usageMetadata.promptTokenCount ?? inputTokens;
        outputTokens = response.usageMetadata.candidatesTokenCount ?? 0;
        totalTokens = response.usageMetadata.totalTokenCount ?? inputTokens + outputTokens;
        if (typeof response.usageMetadata.cachedContentTokenCount === "number") {
          cachedTokens = response.usageMetadata.cachedContentTokenCount;
        }
        if (typeof response.usageMetadata.thoughtsTokenCount === "number") {
          reasoningTokens = response.usageMetadata.thoughtsTokenCount;
        }
        source = "PROVIDER_REPORTED";
      }

      const usage: Usage = {
        inputTokens,
        outputTokens,
        totalTokens,
        cachedTokens,
        reasoningTokens,
        timestamp: now,
        source,
      };

      let finishReason: "stop" | "length" | "tool_calls" | "content_filter" | "error" = "stop";
      if (response.candidates && response.candidates.length > 0) {
        const candidate = response.candidates[0];
        if (candidate.finishReason) {
          const fr = String(candidate.finishReason).toLowerCase();
          if (fr === "stop") finishReason = "stop";
          else if (fr === "max_tokens" || fr === "length") finishReason = "length";
          else if (fr.includes("safety") || fr.includes("block")) finishReason = "content_filter";
          else finishReason = "error";
        }
      }

      const toolCalls: ToolCall[] | undefined = response.candidates
        ?.flatMap((candidate) => candidate.functionCalls ?? [])
        .filter((call) => call?.name)
        .map((call, index) => ({
          id: `call_${index}`,
          name: call.name,
          arguments: typeof call.args === "object" ? call.args ?? {} : { raw: call.args },
        }));

      return {
        success: true,
        content: text,
        providerId: this.providerId,
        modelId,
        usage,
        latencyMs: latency,
        finishReason,
        toolCalls: toolCalls && toolCalls.length > 0 ? toolCalls : undefined,
        metadata: response.usageMetadata ? { usageMetadata: response.usageMetadata } : undefined,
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
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          timestamp: now,
          source: "ESTIMATED",
        },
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

  complete(request: MockCompletionRequest): MockCompletionResult {
    const model = this.listModels().find((m) => m.modelId === request.modelId);
    if (!model) throw new Error(`model_unavailable:${request.modelId}`);
    return {
      providerId: this.providerId,
      modelId: request.modelId,
      text: `[Gemini result for ${request.nodeId}]`,
      inputTokens: request.inputTokens,
      outputTokens: request.outputTokens,
      latencyMs: model.latencyMs,
    };
  }

  classifyError(error: unknown): ProviderErrorClass {
    return classifyGeminiError(error);
  }

  async stream(request: CompletionRequest, onEvent: (event: StreamEvent) => void): Promise<ProviderStreamResult> {
    const startMs = Date.now();
    const now = new Date().toISOString();

    try {
      if (!this.account.enabled) {
        const message = `الحساب "${this.account.accountResourceId}" معطّل ولا يمكنه التنفيذ.`;
        onEvent({ kind: "error", code: "POLICY_BLOCK", message });
        return { success: false, content: "", usage: emptyGeminiUsage(now), latencyMs: 0, finishReason: "error", error: { code: "POLICY_BLOCK", message } };
      }

      const client = this.ensureClient();
      const modelId = request.modelId || this.modelIds[0] || "gemini-2.5-flash";

      const config: Record<string, unknown> = {};
      if (request.temperature !== undefined) config.temperature = request.temperature;
      if (request.maxTokens !== undefined) config.maxOutputTokens = request.maxTokens;

      const contents: string[] = [];
      if (request.systemPrompt) {
        contents.push(`[System Instruction]\n${request.systemPrompt}\n\n${request.prompt ?? ""}`);
      } else if (request.prompt) {
        contents.push(request.prompt);
      }

      const stream = await client.models.generateContentStream({
        model: modelId,
        contents: contents.length > 0 ? contents.join("\n") : "Hello",
        config: Object.keys(config).length > 0 ? config : undefined,
      });

      let text = "";
      let finishReason: ProviderExecutionResult["finishReason"] = "stop";
      let usage = emptyGeminiUsage(now);
      let inputTokens = request.inputTokens;
      let outputTokens = 0;

      for await (const chunk of stream) {
        if (chunk.text) {
          text += chunk.text;
          onEvent({ kind: "delta", text: chunk.text });
        }
        if (chunk.usageMetadata) {
          inputTokens = chunk.usageMetadata.promptTokenCount ?? inputTokens;
          outputTokens = chunk.usageMetadata.candidatesTokenCount ?? outputTokens;
          usage = {
            inputTokens,
            outputTokens,
            totalTokens: chunk.usageMetadata.totalTokenCount ?? inputTokens + outputTokens,
            timestamp: now,
            source: "PROVIDER_REPORTED",
          };
          onEvent({ kind: "finish", usage });
        }
        if (chunk.candidates && chunk.candidates.length > 0) {
          const candidate = chunk.candidates[0];
          if (candidate.finishReason) {
            const fr = String(candidate.finishReason).toLowerCase();
            if (fr === "stop") finishReason = "stop";
            else if (fr === "max_tokens" || fr === "length") finishReason = "length";
            else if (fr.includes("safety") || fr.includes("block")) finishReason = "content_filter";
            else finishReason = "error";
            onEvent({ kind: "finish", finishReason });
          }
        }
      }

      return { success: true, content: text, usage, latencyMs: Date.now() - startMs, finishReason };
    } catch (error) {
      const code = this.classifyError(error);
      const message = redactSecrets(error instanceof Error ? error.message : String(error));
      onEvent({ kind: "error", code, message });
      return { success: false, content: "", usage: emptyGeminiUsage(now), latencyMs: Date.now() - startMs, finishReason: "error", error: { code, message } };
    }
  }
}

function emptyGeminiUsage(timestamp: string): Usage {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp, source: "ESTIMATED" };
}

/** Shared error classification for the Gemini API (SDK + OAuth REST paths). */
export function classifyGeminiError(error: unknown): ProviderErrorClass {
  const msg = error instanceof Error ? error.message : String(error);
  const errObj = error as Record<string, unknown> | null;

  if (errObj && typeof errObj.status === "number") {
    const status = errObj.status as number;
    if (status === 400) return "INVALID_REQUEST";
    if (status === 401 || status === 403) return "AUTH_ERROR";
    if (status === 404) return "MODEL_UNAVAILABLE";
    if (status === 408) return "TIMEOUT";
    if (status === 429) {
      if (/quota|insufficient|RESOURCE_EXHAUSTED/iu.test(msg)) return "QUOTA_EXHAUSTED";
      return "RATE_LIMIT";
    }
    if (status >= 500 && status <= 504) return "PROVIDER_ERROR";
  }

  if (msg.includes("AUTH_ERROR") || msg.includes("API_KEY_INVALID") || msg.includes("API key")) return "AUTH_ERROR";
  if (msg.includes("QUOTA_EXHAUSTED") || msg.includes("quota_exhausted") || msg.includes("insufficient_quota")) return "QUOTA_EXHAUSTED";
  if (msg.includes("RATE_LIMIT") || msg.includes("rate_limit") || msg.includes("429")) return "RATE_LIMIT";
  if (msg.includes("TIMEOUT") || msg.includes("timeout") || msg.includes("DeadlineExceeded")) return "TIMEOUT";
  if (msg.includes("NETWORK_ERROR") || msg.includes("network") || msg.includes("ECONNREFUSED") || msg.includes("ENOTFOUND")) return "NETWORK_ERROR";
  if (msg.includes("INVALID_REQUEST") || msg.includes("400") || msg.includes("INVALID_ARGUMENT")) return "INVALID_REQUEST";
  if (msg.includes("MODEL_UNAVAILABLE") || msg.includes("model_unavailable") || msg.includes("NOT_FOUND") || msg.includes("404")) return "MODEL_UNAVAILABLE";
  if (msg.includes("CONTEXT_TOO_LARGE") || msg.includes("context_too_large") || msg.includes("token limit")) return "CONTEXT_TOO_LARGE";
  if (msg.includes("MALFORMED_RESPONSE") || msg.includes("malformed_response")) return "MALFORMED_RESPONSE";
  if (msg.includes("POLICY_BLOCK") || msg.includes("SAFETY") || msg.includes("safety") || msg.includes("blocked")) return "POLICY_BLOCK";
  if (msg.includes("PROVIDER_ERROR") || msg.includes("InternalServerError") || msg.includes("500") || msg.includes("503")) return "PROVIDER_ERROR";

  return "UNKNOWN_ERROR";
}
