import type { ModelCatalogEntry } from "../../core/types.ts";

export interface AnthropicModelConfig {
  modelId: string;
  displayName: string;
  contextWindowTokens: number;
  supportsTools: boolean;
  supportsStructuredOutput: boolean;
  supportsVision: boolean;
  supportsCode: boolean;
  supportsCaching: boolean;
  supportsReasoning: boolean;
  inputCostPerMillion: number;
  outputCostPerMillion: number;
  latencyMs: number;
  qualityScore: number;
  reliabilityScore: number;
}

const ANTHROPIC_MODELS: AnthropicModelConfig[] = [
  {
    modelId: "claude-3-7-sonnet",
    displayName: "Claude 3.7 Sonnet",
    contextWindowTokens: 200_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    supportsCode: true,
    supportsCaching: true,
    supportsReasoning: true,
    inputCostPerMillion: 3.00,
    outputCostPerMillion: 15.00,
    latencyMs: 900,
    qualityScore: 0.95,
    reliabilityScore: 0.92,
  },
  {
    modelId: "claude-3-5-sonnet",
    displayName: "Claude 3.5 Sonnet",
    contextWindowTokens: 200_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    supportsCode: true,
    supportsCaching: true,
    supportsReasoning: false,
    inputCostPerMillion: 3.00,
    outputCostPerMillion: 15.00,
    latencyMs: 800,
    qualityScore: 0.92,
    reliabilityScore: 0.93,
  },
  {
    modelId: "claude-3-5-haiku",
    displayName: "Claude 3.5 Haiku",
    contextWindowTokens: 200_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    supportsCode: true,
    supportsCaching: true,
    supportsReasoning: false,
    inputCostPerMillion: 0.80,
    outputCostPerMillion: 4.00,
    latencyMs: 400,
    qualityScore: 0.80,
    reliabilityScore: 0.95,
  },
];

export function getAnthropicModelConfigs(): AnthropicModelConfig[] {
  return ANTHROPIC_MODELS.map((m) => ({ ...m }));
}

export function getAnthropicModelConfig(modelId: string): AnthropicModelConfig | undefined {
  return ANTHROPIC_MODELS.find((m) => m.modelId === modelId);
}

export function toModelCatalogEntry(config: AnthropicModelConfig, providerId: string): ModelCatalogEntry {
  return {
    modelId: config.modelId,
    providerId,
    providerKind: "anthropic",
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

function modelTaskTypes(config: AnthropicModelConfig): string[] {
  const types = ["simple", "summary", "writing"];
  if (config.supportsCode) types.push("coding", "architecture", "complex");
  if (config.supportsReasoning) types.push("reasoning");
  if (config.contextWindowTokens >= 100_000) types.push("research");
  return types;
}
