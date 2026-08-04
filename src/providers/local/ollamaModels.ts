import type { ModelCatalogEntry } from "../../core/types.ts";

export interface OllamaModelConfig {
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

const OLLAMA_MODELS: OllamaModelConfig[] = [
  {
    modelId: "llama3.2:3b",
    displayName: "Llama 3.2 3B (Ollama)",
    contextWindowTokens: 128_000,
    supportsTools: true,
    supportsStructuredOutput: false,
    supportsVision: false,
    supportsCode: true,
    supportsReasoning: false,
    inputCostPerMillion: 0,
    outputCostPerMillion: 0,
    latencyMs: 200,
    qualityScore: 0.70,
    reliabilityScore: 0.80,
  },
  {
    modelId: "llama3.2:8b",
    displayName: "Llama 3.2 8B (Ollama)",
    contextWindowTokens: 128_000,
    supportsTools: true,
    supportsStructuredOutput: false,
    supportsVision: false,
    supportsCode: true,
    supportsReasoning: false,
    inputCostPerMillion: 0,
    outputCostPerMillion: 0,
    latencyMs: 400,
    qualityScore: 0.78,
    reliabilityScore: 0.82,
  },
  {
    modelId: "qwen2.5-coder:7b",
    displayName: "Qwen 2.5 Coder 7B (Ollama)",
    contextWindowTokens: 32_000,
    supportsTools: false,
    supportsStructuredOutput: false,
    supportsVision: false,
    supportsCode: true,
    supportsReasoning: false,
    inputCostPerMillion: 0,
    outputCostPerMillion: 0,
    latencyMs: 350,
    qualityScore: 0.80,
    reliabilityScore: 0.84,
  },
  {
    modelId: "deepseek-r1:14b",
    displayName: "DeepSeek R1 14B (Ollama)",
    contextWindowTokens: 64_000,
    supportsTools: false,
    supportsStructuredOutput: false,
    supportsVision: false,
    supportsCode: true,
    supportsReasoning: true,
    inputCostPerMillion: 0,
    outputCostPerMillion: 0,
    latencyMs: 600,
    qualityScore: 0.82,
    reliabilityScore: 0.80,
  },
];

export function getOllamaModelConfigs(): OllamaModelConfig[] {
  return OLLAMA_MODELS.map((m) => ({ ...m }));
}

export function getOllamaModelConfig(modelId: string): OllamaModelConfig | undefined {
  return OLLAMA_MODELS.find((m) => m.modelId === modelId);
}

export function toModelCatalogEntry(config: OllamaModelConfig, providerId: string): ModelCatalogEntry {
  return {
    modelId: config.modelId,
    providerId,
    providerKind: "local",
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
    inputCostPerMillion: 0,
    outputCostPerMillion: 0,
    latencyMs: config.latencyMs,
    qualityScore: config.qualityScore,
    reliabilityScore: config.reliabilityScore,
    policyStatus: "ALLOWED",
    available: true,
  };
}

function modelTaskTypes(config: OllamaModelConfig): string[] {
  const types = ["simple", "summary", "formatting"];
  if (config.supportsCode) types.push("coding");
  if (config.supportsReasoning) types.push("reasoning");
  if (config.contextWindowTokens >= 100_000) types.push("research", "architecture");
  return types;
}
