import type { ModelCatalogEntry } from "../../core/types.ts";

export interface OpenRouterModelConfig {
  modelId: string;
  displayName: string;
  contextWindowTokens: number;
  supportsTools: boolean;
  supportsStructuredOutput: boolean;
  supportsVision: boolean;
  supportsCode: boolean;
  supportsReasoning: boolean;
  inputCostPerMillion: number;
  outputCostPerMillion: number;
  latencyMs: number;
  qualityScore: number;
  reliabilityScore: number;
}

const OPENROUTER_MODELS: OpenRouterModelConfig[] = [
  {
    modelId: "anthropic/claude-3.5-sonnet",
    displayName: "Claude 3.5 Sonnet (OpenRouter)",
    contextWindowTokens: 200_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    supportsCode: true,
    supportsReasoning: false,
    inputCostPerMillion: 3.00,
    outputCostPerMillion: 15.00,
    latencyMs: 900,
    qualityScore: 0.92,
    reliabilityScore: 0.90,
  },
  {
    modelId: "openai/gpt-4o",
    displayName: "GPT-4o (OpenRouter)",
    contextWindowTokens: 128_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    supportsCode: true,
    supportsReasoning: false,
    inputCostPerMillion: 2.50,
    outputCostPerMillion: 10.00,
    latencyMs: 750,
    qualityScore: 0.90,
    reliabilityScore: 0.89,
  },
  {
    modelId: "deepseek/deepseek-r1",
    displayName: "DeepSeek R1 (OpenRouter)",
    contextWindowTokens: 128_000,
    supportsTools: true,
    supportsStructuredOutput: false,
    supportsVision: false,
    supportsCode: true,
    supportsReasoning: true,
    inputCostPerMillion: 0.55,
    outputCostPerMillion: 2.19,
    latencyMs: 1100,
    qualityScore: 0.88,
    reliabilityScore: 0.85,
  },
  {
    modelId: "meta-llama/llama-3.3-70b-instruct",
    displayName: "Llama 3.3 70B (OpenRouter)",
    contextWindowTokens: 128_000,
    supportsTools: true,
    supportsStructuredOutput: false,
    supportsVision: false,
    supportsCode: true,
    supportsReasoning: false,
    inputCostPerMillion: 0.13,
    outputCostPerMillion: 0.40,
    latencyMs: 600,
    qualityScore: 0.82,
    reliabilityScore: 0.88,
  },
];

export function getOpenRouterModelConfigs(): OpenRouterModelConfig[] {
  return OPENROUTER_MODELS.map((m) => ({ ...m }));
}

export function getOpenRouterModelConfig(modelId: string): OpenRouterModelConfig | undefined {
  return OPENROUTER_MODELS.find((m) => m.modelId === modelId);
}

export function toModelCatalogEntry(config: OpenRouterModelConfig, providerId: string): ModelCatalogEntry {
  return {
    modelId: config.modelId,
    providerId,
    providerKind: "openrouter",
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
  };
}

function modelTaskTypes(config: OpenRouterModelConfig): string[] {
  const types = ["simple", "summary", "formatting"];
  if (config.supportsCode) types.push("coding", "complex");
  if (config.supportsReasoning) types.push("reasoning");
  if (config.contextWindowTokens >= 100_000) types.push("research", "architecture");
  return types;
}
