/**
 * AI OS Core — OpenAI-compatible cloud providers (Mistral, DeepSeek, Groq).
 *
 * These three providers expose OpenAI-style Chat Completions REST APIs, so
 * they reuse the production OpenAI adapter as a plugin — no provider-specific
 * logic in the Router, Executor, or any other Core component. Each provider
 * is described by data only (env var, base URL, model catalog) and created
 * through the standard factory shape (account / credential ref / policy /
 * provider), exactly like the other adapters.
 */

import type { AccountResource, CredentialRef, ModelCatalogEntry, ProviderKind, ProviderPolicy } from "../../core/types.ts";
import { OpenAIProvider } from "../openai/openaiProvider.ts";
import type { OpenAIModelConfig } from "../openai/openaiModels.ts";
import { defaultCapabilities, type CapabilityMap } from "../types.ts";

export interface CompatProviderSpec {
  providerId: string;
  envName: string;
  baseUrl: string;
  providerKind: ProviderKind;
  models: OpenAIModelConfig[];
}

export const COMPAT_PROVIDERS: CompatProviderSpec[] = [
  {
    providerId: "mistral",
    envName: "MISTRAL_API_KEY",
    baseUrl: "https://api.mistral.ai/v1",
    providerKind: "mistral",
    models: [
      {
        modelId: "mistral-large-latest",
        displayName: "Mistral Large",
        contextWindowTokens: 128_000,
        supportsTools: true,
        supportsStructuredOutput: true,
        supportsVision: false,
        supportsCode: true,
        supportsReasoning: true,
        inputCostPerMillion: 2.0,
        outputCostPerMillion: 6.0,
        latencyMs: 750,
        qualityScore: 0.88,
        reliabilityScore: 0.92,
      },
      {
        modelId: "mistral-small-latest",
        displayName: "Mistral Small",
        contextWindowTokens: 32_000,
        supportsTools: true,
        supportsStructuredOutput: true,
        supportsVision: false,
        supportsCode: true,
        supportsReasoning: false,
        inputCostPerMillion: 0.1,
        outputCostPerMillion: 0.3,
        latencyMs: 400,
        qualityScore: 0.78,
        reliabilityScore: 0.94,
      },
      {
        modelId: "codestral-latest",
        displayName: "Codestral",
        contextWindowTokens: 32_000,
        supportsTools: true,
        supportsStructuredOutput: false,
        supportsVision: false,
        supportsCode: true,
        supportsReasoning: false,
        inputCostPerMillion: 0.3,
        outputCostPerMillion: 0.9,
        latencyMs: 450,
        qualityScore: 0.85,
        reliabilityScore: 0.90,
      },
      {
        modelId: "open-mistral-nemo",
        displayName: "Mistral Nemo",
        contextWindowTokens: 128_000,
        supportsTools: true,
        supportsStructuredOutput: false,
        supportsVision: false,
        supportsCode: true,
        supportsReasoning: false,
        inputCostPerMillion: 0.15,
        outputCostPerMillion: 0.15,
        latencyMs: 500,
        qualityScore: 0.74,
        reliabilityScore: 0.90,
      },
    ],
  },
  {
    providerId: "deepseek",
    envName: "DEEPSEEK_API_KEY",
    baseUrl: "https://api.deepseek.com",
    providerKind: "deepseek",
    models: [
      {
        modelId: "deepseek-chat",
        displayName: "DeepSeek Chat (V3)",
        contextWindowTokens: 64_000,
        supportsTools: true,
        supportsStructuredOutput: false,
        supportsVision: false,
        supportsCode: true,
        supportsReasoning: false,
        inputCostPerMillion: 0.27,
        outputCostPerMillion: 1.10,
        latencyMs: 600,
        qualityScore: 0.84,
        reliabilityScore: 0.91,
      },
    ],
  },
  {
    providerId: "groq",
    envName: "GROQ_API_KEY",
    baseUrl: "https://api.groq.com/openai/v1",
    providerKind: "groq",
    models: [
      {
        modelId: "llama-3.3-70b-versatile",
        displayName: "Llama 3.3 70B",
        contextWindowTokens: 128_000,
        supportsTools: true,
        supportsStructuredOutput: true,
        supportsVision: false,
        supportsCode: true,
        supportsReasoning: false,
        inputCostPerMillion: 0.59,
        outputCostPerMillion: 0.79,
        latencyMs: 350,
        qualityScore: 0.86,
        reliabilityScore: 0.94,
      },
      {
        modelId: "llama-3.1-8b-instant",
        displayName: "Llama 3.1 8B",
        contextWindowTokens: 128_000,
        supportsTools: true,
        supportsStructuredOutput: false,
        supportsVision: false,
        supportsCode: true,
        supportsReasoning: false,
        inputCostPerMillion: 0.05,
        outputCostPerMillion: 0.08,
        latencyMs: 250,
        qualityScore: 0.72,
        reliabilityScore: 0.95,
      },
      {
        modelId: "gemma2-9b-it",
        displayName: "Gemma 2 9B",
        contextWindowTokens: 8_192,
        supportsTools: false,
        supportsStructuredOutput: false,
        supportsVision: false,
        supportsCode: true,
        supportsReasoning: false,
        inputCostPerMillion: 0.20,
        outputCostPerMillion: 0.20,
        latencyMs: 250,
        qualityScore: 0.72,
        reliabilityScore: 0.94,
      },
      {
        modelId: "qwen-2.5-coder-32b",
        displayName: "Qwen 2.5 Coder 32B",
        contextWindowTokens: 128_000,
        supportsTools: true,
        supportsStructuredOutput: false,
        supportsVision: false,
        supportsCode: true,
        supportsReasoning: false,
        inputCostPerMillion: 0.79,
        outputCostPerMillion: 0.79,
        latencyMs: 400,
        qualityScore: 0.85,
        reliabilityScore: 0.93,
      },
      {
        modelId: "deepseek-r1-distill-llama-70b",
        displayName: "DeepSeek R1 Distill 70B",
        contextWindowTokens: 128_000,
        supportsTools: false,
        supportsStructuredOutput: false,
        supportsVision: false,
        supportsCode: true,
        supportsReasoning: true,
        inputCostPerMillion: 0.75,
        outputCostPerMillion: 0.99,
        latencyMs: 700,
        qualityScore: 0.83,
        reliabilityScore: 0.92,
      },
    ],
  },
];

export function compatSpecFor(providerId: string): CompatProviderSpec | undefined {
  return COMPAT_PROVIDERS.find((spec) => spec.providerId === providerId);
}

/** OpenAI-compatible adapter bound to one provider's catalog + endpoint. */
export class CompatProvider extends OpenAIProvider {
  private readonly catalog: OpenAIModelConfig[];

  constructor(providerId: string, apiKey: string | null, account: AccountResource, catalog: OpenAIModelConfig[], fetchImpl: typeof fetch, baseUrl: string) {
    super(providerId, apiKey, account, catalog.map((model) => model.modelId), fetchImpl, baseUrl);
    this.catalog = catalog;
  }

  listModels(): ModelCatalogEntry[] {
    return this.catalog.map((config) => ({
      modelId: config.modelId,
      providerId: this.providerId,
      providerKind: (compatSpecFor(this.providerId)?.providerKind ?? "openai") as ProviderKind,
      displayName: config.displayName,
      taskTypes: modelTaskTypes(config),
      contextWindowTokens: config.contextWindowTokens,
      supports: {
        tools: config.supportsTools,
        structuredOutput: config.supportsStructuredOutput,
        vision: config.supportsVision,
        citations: false,
        code: config.supportsCode,
      },
      inputCostPerMillion: config.inputCostPerMillion,
      outputCostPerMillion: config.outputCostPerMillion,
      latencyMs: config.latencyMs,
      qualityScore: config.qualityScore,
      reliabilityScore: config.reliabilityScore,
      policyStatus: "ALLOWED",
      available: true,
    }));
  }

  getCapabilities(modelId?: string): CapabilityMap {
    const config = modelId ? this.catalog.find((model) => model.modelId === modelId) : this.catalog[0];
    if (!config) return defaultCapabilities();
    const caps = defaultCapabilities();
    caps.reasoning = config.supportsReasoning;
    caps.coding = config.supportsCode;
    caps.research = config.contextWindowTokens >= 100_000;
    caps.long_context = config.contextWindowTokens >= 100_000;
    caps.structured_output = config.supportsStructuredOutput;
    caps.tool_calling = config.supportsTools;
    caps.vision = config.supportsVision;
    caps.fast_response = config.latencyMs < 500;
    caps.high_quality = config.qualityScore >= 0.85;
    caps.low_cost = config.inputCostPerMillion <= 0.5 && config.outputCostPerMillion <= 1.0;
    return caps;
  }
}

function modelTaskTypes(config: OpenAIModelConfig): string[] {
  const types = ["simple", "summary", "formatting"];
  if (config.supportsCode) types.push("coding", "architecture", "complex");
  if (config.supportsReasoning) types.push("reasoning");
  if (config.contextWindowTokens >= 100_000) types.push("research", "writing");
  return types;
}

export function createCompatAccount(providerId: string, modelIds: string[]): AccountResource {
  return {
    accountResourceId: `acct_${providerId}`,
    providerId,
    accountIdentifier: `${providerId}-api`,
    authenticationMethod: "api_key",
    policyStatus: "UNKNOWN",
    enabled: true,
    availableModels: modelIds,
    quota: null,
    lastPolicyVerification: null,
  };
}

export function createCompatCredentialRef(providerId: string, envName: string): CredentialRef {
  return {
    credentialRefId: `cred_acct_${providerId}`,
    providerId,
    accountResourceId: `acct_${providerId}`,
    secretBackend: "environment",
    secretName: envName,
    scopeSummary: `${providerId} API key from environment only.`,
    createdAt: null,
    rotatedAt: null,
    enabled: true,
  };
}

export function createCompatPolicy(providerId: string, envName: string): ProviderPolicy {
  return {
    providerId,
    policyStatus: "UNKNOWN",
    multipleAccounts: "RESTRICTED",
    freeQuotaAccumulation: "PROHIBITED",
    apiAutomation: "ALLOWED",
    browserAutomation: "UNKNOWN",
    accountSwitching: "RESTRICTED",
    apiKeyUsage: "RESTRICTED",
    freeTierRestrictions: "يُدار استخدام المفتاح وفق شروط الاستخدام الرسمية للمزوّد. لا تجميع حسابات للتحايل.",
    policyUrls: [],
    evidenceSummary: `${providerId} policy is UNKNOWN pending human review. Platform API key (${envName}) only.`,
    lastCheckedAt: "2026-08-03",
    reviewRequiredBeforeUse: true,
  };
}

/** Create the provider from the process environment (standard factory shape). */
export function createCompatProvider(providerId: string, fetchImpl?: typeof fetch): CompatProvider {
  const spec = compatSpecFor(providerId);
  if (!spec) throw new Error(`unsupported_provider:${providerId}`);
  const account = createCompatAccount(providerId, spec.models.map((model) => model.modelId));
  const apiKey = process.env[spec.envName]?.trim() || null;
  return new CompatProvider(providerId, apiKey, account, spec.models, fetchImpl ?? fetch, spec.baseUrl);
}
