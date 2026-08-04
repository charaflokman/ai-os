import type { AccountResource, ModelCatalogEntry } from "../../core/types.ts";
import type {
  CapabilityMap,
  CompletionRequest,
  MockCompletionRequest,
  MockCompletionResult,
  ProviderAdapter,
  ProviderErrorClass,
  ProviderExecutionResult,
  ProviderHealth,
  Quota,
  QuotaSource,
  Usage,
} from "../types.ts";
import { defaultCapabilities } from "../types.ts";
import type { ToolCall } from "../../core/tools.ts";
import { redactSecrets } from "../../core/tracing.ts";
import { getGeminiModelConfig, getGeminiModelConfigs, toModelCatalogEntry } from "./geminiModels.ts";
import { classifyGeminiError } from "./geminiProvider.ts";
import { GEMINI_REST_ENDPOINT } from "./geminiOauth.ts";
import type { OAuthFetchLike } from "../../core/oauth.ts";
import { defaultFetch } from "../../core/oauth.ts";

/**
 * Phase 17 — Gemini API via official user OAuth (REST + Bearer token).
 *
 * The Generative Language API accepts Google OAuth access tokens on the
 * `Authorization: Bearer` header (official REST mechanism — see
 * ai.google.dev/gemini-api/docs/oauth and the Google AI forum thread
 * #77699: core endpoints work with OAuth; the Files upload endpoint still
 * requires an API key). The @google/genai SDK used by the API-key path does
 * not accept user OAuth tokens for the non-Vertex Gemini API, so this
 * adapter calls the official REST endpoints directly with an injected
 * token provider (lazy refresh, never logged).
 *
 * Free-tier classification is inherited from the shared model catalog;
 * quota is honestly UNKNOWN for OAuth (per-user Cloud quota is not exposed).
 */
export class GeminiOAuthProvider implements ProviderAdapter {
  public readonly providerId: string;
  public readonly providerKind = "google_gemini" as const;
  private account: AccountResource;
  private readonly modelIds: string[];
  private readonly tokenProvider: () => Promise<string | null>;
  private readonly fetchImpl: OAuthFetchLike;
  private cachedHealth: { status: ProviderHealth; expiresAt: number } | null = null;

  constructor(providerId: string, account: AccountResource, tokenProvider: () => Promise<string | null>, modelIds: string[] = [], fetchImpl: OAuthFetchLike = defaultFetch) {
    this.providerId = providerId;
    this.account = account;
    this.tokenProvider = tokenProvider;
    this.modelIds = modelIds;
    this.fetchImpl = fetchImpl;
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
    const token = await this.tokenProvider();
    if (!token || !this.account.enabled) {
      return { totalTokens: await this.estimateTokens(text), source: "ESTIMATED" };
    }
    try {
      const model = modelId || this.modelIds[0] || "gemini-2.5-flash";
      const response = await this.fetchImpl(`${GEMINI_REST_ENDPOINT}/models/${model}:countTokens`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text }] }] }),
      });
      const payload = await response.json();
      if (response.ok && typeof payload.totalTokens === "number" && payload.totalTokens > 0) {
        return { totalTokens: payload.totalTokens as number, source: "PROVIDER_REPORTED" };
      }
      return { totalTokens: await this.estimateTokens(text), source: "ESTIMATED" };
    } catch {
      return { totalTokens: await this.estimateTokens(text), source: "ESTIMATED" };
    }
  }

  getQuota(): Quota {
    return {
      unit: "tokens",
      source: "UNKNOWN",
      confidence: "unknown",
      observedAt: new Date().toISOString(),
      limit: undefined,
      remaining: undefined,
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
    if (optInRealRequest) {
      return this.doRealHealthCheck(now);
    }
    return {
      status: "AVAILABLE",
      latencyMs: 0,
      checkedAt: now,
      reason: "OAuth: يُفترض التوفر عند وجود توكن؛ استخدم optInRealRequest لاختبار الاتصال الفعلي.",
    };
  }

  private async doRealHealthCheck(now: string): Promise<ProviderHealth> {
    try {
      const start = Date.now();
      const result = await this.countTokens("ping", this.modelIds[0]);
      const latency = Date.now() - start;
      return {
        status: result.source === "PROVIDER_REPORTED" ? "AVAILABLE" : "DEGRADED",
        latencyMs: latency,
        checkedAt: now,
        reason: result.source === "PROVIDER_REPORTED" ? undefined : "تعذر عدّ التوكنات (تقديري فقط).",
      };
    } catch (error) {
      const classified = this.classifyError(error);
      return {
        status: classified === "AUTH_ERROR" || classified === "NETWORK_ERROR" ? "UNAVAILABLE" : "DEGRADED",
        latencyMs: 0,
        checkedAt: now,
        reason: redactSecrets(error instanceof Error ? error.message : String(error)),
      };
    }
  }

  async execute(request: CompletionRequest): Promise<ProviderExecutionResult> {
    const startMs = Date.now();
    const now = new Date().toISOString();
    try {
      if (!this.account.enabled) {
        return this.fail(request, "POLICY_BLOCK", `الحساب "${this.account.accountResourceId}" معطّل ولا يمكنه التنفيذ.`, startMs, now);
      }
      const token = await this.tokenProvider();
      if (!token) {
        return this.fail(request, "AUTH_ERROR", `AUTH_ERROR:${this.providerId}:لا يوجد توكن OAuth صالح (انتهى أو أُلغي).`, startMs, now);
      }
      const modelId = request.modelId || this.modelIds[0] || "gemini-2.5-flash";
      const body: Record<string, unknown> = {
        contents: [
          {
            role: "user",
            parts: [{ text: request.systemPrompt ? `[System Instruction]\n${request.systemPrompt}\n\n${request.prompt ?? ""}` : (request.prompt ?? "Hello") }],
          },
        ],
      };
      const generationConfig: Record<string, unknown> = {};
      if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
      if (request.maxTokens !== undefined) generationConfig.maxOutputTokens = request.maxTokens;
      if (request.outputSchema) {
        generationConfig.responseSchema = request.outputSchema as Record<string, unknown>;
        generationConfig.responseMimeType = "application/json";
      }
      if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;
      if (request.tools && request.tools.length > 0) {
        body.tools = request.tools.map((tool) => ({
          functionDeclarations: [{ name: tool.name, description: tool.description, parameters: tool.argsSchema }],
        }));
      }

      const response = await this.fetchImpl(`${GEMINI_REST_ENDPOINT}/models/${modelId}:generateContent`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await response.json();
      if (!response.ok) {
        throw apiError(response.status, payload);
      }

      const candidates = Array.isArray(payload.candidates) ? (payload.candidates as Array<Record<string, unknown>>) : [];
      const text = (candidates[0]?.content as { parts?: Array<{ text?: string }> } | undefined)
        ?.parts?.map((part) => part.text ?? "").join("") ?? "";
      let finishReason: ProviderExecutionResult["finishReason"] = "stop";
      const rawFinish = candidates[0]?.finishReason;
      if (typeof rawFinish === "string") {
        const fr = rawFinish.toLowerCase();
        if (fr === "stop") finishReason = "stop";
        else if (fr === "max_tokens" || fr === "length") finishReason = "length";
        else if (fr.includes("safety") || fr.includes("block")) finishReason = "content_filter";
        else finishReason = "error";
      }

      const toolCalls: ToolCall[] | undefined = candidates
        .flatMap((candidate) => ((candidate.content as { parts?: Array<{ functionCall?: { name?: string; args?: Record<string, unknown> } }> } | undefined)?.parts ?? []))
        .map((part) => part.functionCall)
        .filter((call): call is { name?: string; args?: Record<string, unknown> } => Boolean(call?.name))
        .map((call, index) => ({ id: `call_${index}`, name: call.name!, arguments: call.args ?? {} }));

      const usageMeta = (payload.usageMetadata ?? {}) as Record<string, unknown>;
      const usage: Usage = {
        inputTokens: typeof usageMeta.promptTokenCount === "number" ? usageMeta.promptTokenCount : request.inputTokens,
        outputTokens: typeof usageMeta.candidatesTokenCount === "number" ? usageMeta.candidatesTokenCount : 0,
        totalTokens: typeof usageMeta.totalTokenCount === "number" ? usageMeta.totalTokenCount : request.inputTokens,
        cachedTokens: typeof usageMeta.cachedContentTokenCount === "number" ? (usageMeta.cachedContentTokenCount as number) : undefined,
        reasoningTokens: typeof usageMeta.thoughtsTokenCount === "number" ? (usageMeta.thoughtsTokenCount as number) : undefined,
        timestamp: now,
        source: usageMeta.promptTokenCount === undefined ? "ESTIMATED" : "PROVIDER_REPORTED",
      };

      return {
        success: true,
        content: text,
        providerId: this.providerId,
        modelId,
        usage,
        latencyMs: Date.now() - startMs,
        finishReason,
        toolCalls: toolCalls && toolCalls.length > 0 ? toolCalls : undefined,
      };
    } catch (error) {
      const errorClass = this.classifyError(error);
      return this.fail(request, errorClass, redactSecrets(error instanceof Error ? error.message : String(error)), startMs, now, error);
    }
  }

  complete(request: MockCompletionRequest): MockCompletionResult {
    const model = this.listModels().find((m) => m.modelId === request.modelId);
    if (!model) throw new Error(`model_unavailable:${request.modelId}`);
    return {
      providerId: this.providerId,
      modelId: request.modelId,
      text: `[Gemini OAuth result for ${request.nodeId}]`,
      inputTokens: request.inputTokens,
      outputTokens: request.outputTokens,
      latencyMs: model.latencyMs,
    };
  }

  classifyError(error: unknown): ProviderErrorClass {
    return classifyGeminiError(error);
  }

  private fail(request: CompletionRequest, code: ProviderErrorClass, message: string, startMs: number, now: string, raw?: unknown): ProviderExecutionResult {
    return {
      success: false,
      content: "",
      providerId: this.providerId,
      modelId: request.modelId,
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp: now, source: "ESTIMATED" },
      latencyMs: Date.now() - startMs,
      finishReason: "error",
      error: { code, message, raw: raw instanceof Error ? { name: raw.name, message: redactSecrets(raw.message) } : undefined },
    };
  }
}

function apiError(status: number, payload: Record<string, unknown>): Error & { status: number } {
  const error = payload.error as { message?: string; code?: number } | undefined;
  const message = error?.message ?? `HTTP ${status}`;
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

export function createGeminiOAuthAccount(providerId: string): AccountResource {
  return {
    accountResourceId: `acct_${providerId}`,
    providerId,
    accountIdentifier: "gemini-oauth",
    authenticationMethod: "oauth",
    policyStatus: "UNKNOWN",
    enabled: true,
    availableModels: getGeminiModelConfigs().map((m) => m.modelId),
    quota: null,
    lastPolicyVerification: null,
  };
}
