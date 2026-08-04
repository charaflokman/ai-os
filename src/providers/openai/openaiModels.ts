import type { ModelCatalogEntry } from "../../core/types.ts";

export interface OpenAIModelConfig {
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

const OPENAI_MODELS: OpenAIModelConfig[] = [
  {
    modelId: "gpt-4o",
    displayName: "GPT-4o",
    contextWindowTokens: 128_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    supportsCode: true,
    supportsReasoning: false,
    inputCostPerMillion: 2.50,
    outputCostPerMillion: 10.00,
    latencyMs: 700,
    qualityScore: 0.90,
    reliabilityScore: 0.94,
  },
  {
    modelId: "gpt-4o-mini",
    displayName: "GPT-4o mini",
    contextWindowTokens: 128_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    supportsCode: true,
    supportsReasoning: false,
    inputCostPerMillion: 0.15,
    outputCostPerMillion: 0.60,
    latencyMs: 400,
    qualityScore: 0.82,
    reliabilityScore: 0.96,
  },
  {
    modelId: "o3-mini",
    displayName: "o3 mini",
    contextWindowTokens: 200_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: false,
    supportsCode: true,
    supportsReasoning: true,
    inputCostPerMillion: 1.10,
    outputCostPerMillion: 4.40,
    latencyMs: 900,
    qualityScore: 0.90,
    reliabilityScore: 0.92,
  },
  {
    modelId: "o1",
    displayName: "o1",
    contextWindowTokens: 200_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    supportsCode: true,
    supportsReasoning: true,
    inputCostPerMillion: 15.00,
    outputCostPerMillion: 60.00,
    latencyMs: 1500,
    qualityScore: 0.95,
    reliabilityScore: 0.90,
  },
];

export function getOpenAIModelConfigs(): OpenAIModelConfig[] {
  return OPENAI_MODELS.map((m) => ({ ...m }));
}

export function getOpenAIModelConfig(modelId: string): OpenAIModelConfig | undefined {
  return OPENAI_MODELS.find((m) => m.modelId === modelId);
}

export function toModelCatalogEntry(config: OpenAIModelConfig, providerId: string): ModelCatalogEntry {
  return {
    modelId: config.modelId,
    providerId,
    providerKind: "openai",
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

function modelTaskTypes(config: OpenAIModelConfig): string[] {
  const types = ["simple", "summary", "formatting"];
  if (config.supportsCode) types.push("coding", "architecture", "complex");
  if (config.supportsReasoning) types.push("reasoning");
  if (config.contextWindowTokens >= 100_000) types.push("research", "writing");
  return types;
}
