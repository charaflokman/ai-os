import type { ModelCatalogEntry } from "../../core/types.ts";

export interface GeminiModelConfig {
  modelId: string;
  displayName: string;
  contextWindowTokens: number;
  supportsTools: boolean;
  supportsStructuredOutput: boolean;
  supportsVision: boolean;
  supportsCode: boolean;
  supportsCaching: boolean;
  supportsSearchGrounding: boolean;
  inputCostPerMillion: number;
  outputCostPerMillion: number;
  latencyMs: number;
  qualityScore: number;
  reliabilityScore: number;
}

const GEMINI_MODELS: GeminiModelConfig[] = [
  {
    modelId: "gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    contextWindowTokens: 1_048_576,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    supportsCode: true,
    supportsCaching: true,
    supportsSearchGrounding: true,
    inputCostPerMillion: 0.15,
    outputCostPerMillion: 0.60,
    latencyMs: 800,
    qualityScore: 0.88,
    reliabilityScore: 0.95,
  },
  {
    modelId: "gemini-2.5-pro",
    displayName: "Gemini 2.5 Pro",
    contextWindowTokens: 1_048_576,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    supportsCode: true,
    supportsCaching: true,
    supportsSearchGrounding: true,
    inputCostPerMillion: 1.25,
    outputCostPerMillion: 5.00,
    latencyMs: 1200,
    qualityScore: 0.94,
    reliabilityScore: 0.93,
  },
  {
    modelId: "gemini-2.0-flash",
    displayName: "Gemini 2.0 Flash",
    contextWindowTokens: 2_097_152,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    supportsCode: true,
    supportsCaching: true,
    supportsSearchGrounding: true,
    inputCostPerMillion: 0.10,
    outputCostPerMillion: 0.40,
    latencyMs: 600,
    qualityScore: 0.82,
    reliabilityScore: 0.96,
  },
];

export function getGeminiModelConfigs(): GeminiModelConfig[] {
  return GEMINI_MODELS.map((m) => ({ ...m }));
}

export function getGeminiModelConfig(modelId: string): GeminiModelConfig | undefined {
  return GEMINI_MODELS.find((m) => m.modelId === modelId);
}

export function toModelCatalogEntry(config: GeminiModelConfig, providerId: string): ModelCatalogEntry {
  return {
    modelId: config.modelId,
    providerId,
    providerKind: "google_gemini",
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

function modelTaskTypes(config: GeminiModelConfig): string[] {
  const types = ["simple", "summary"];
  if (config.supportsCode) types.push("coding");
  if (config.supportsTools) types.push("complex");
  if (config.supportsVision) types.push("vision");
  if (config.contextWindowTokens >= 100_000) types.push("research", "architecture", "writing");
  return types;
}
