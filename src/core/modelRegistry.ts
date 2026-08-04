import type { CapabilityMap } from "../providers/types.ts";
import { defaultCapabilities } from "../providers/types.ts";
import type { ProviderAdapter } from "../providers/types.ts";
import type { ProviderRegistry } from "./providerRegistry.ts";

export interface RegistryModelEntry {
  providerId: string;
  modelId: string;
  displayName: string;
  capabilities: CapabilityMap;
  contextWindow: number;
  inputCost: number;
  outputCost: number;
  available: boolean;
  metadata: Record<string, unknown>;
}

export class ModelRegistry {
  private readonly providerRegistry: ProviderRegistry;
  private cache: RegistryModelEntry[] | null = null;

  constructor(providerRegistry: ProviderRegistry) {
    this.providerRegistry = providerRegistry;
  }

  getAll(): RegistryModelEntry[] {
    if (!this.cache) {
      const entries: RegistryModelEntry[] = [];
      for (const provider of this.providerRegistry.list()) {
        const models = provider.listModels();
        for (const model of models) {
          const caps = provider.getCapabilities(model.modelId);
          entries.push({
            providerId: model.providerId,
            modelId: model.modelId,
            displayName: model.displayName,
            capabilities: caps,
            contextWindow: model.contextWindowTokens,
            inputCost: model.inputCostPerMillion,
            outputCost: model.outputCostPerMillion,
            available: model.available,
            metadata: {
              providerKind: model.providerKind,
              qualityScore: model.qualityScore,
              reliabilityScore: model.reliabilityScore,
              latencyMs: model.latencyMs,
              policyStatus: model.policyStatus,
              taskTypes: model.taskTypes,
            },
          });
        }
      }
      this.cache = entries;
    }
    return this.cache.map((entry) => ({
      ...entry,
      capabilities: { ...entry.capabilities },
      metadata: { ...entry.metadata, taskTypes: [...(entry.metadata.taskTypes as string[])] },
    }));
  }

  findById(modelId: string): RegistryModelEntry | undefined {
    return this.getAll().find((m) => m.modelId === modelId);
  }

  findByCapability(capability: keyof CapabilityMap): RegistryModelEntry[] {
    return this.getAll().filter((m) => m.capabilities[capability]);
  }

  findByProvider(providerId: string): RegistryModelEntry[] {
    return this.getAll().filter((m) => m.providerId === providerId);
  }

  clearCache(): void {
    this.cache = null;
  }
}

export function difficultyToCapabilityRequirements(difficulty: {
  reasoningComplexity: string;
  codingComplexity: string;
  researchComplexity: string;
  contextRequirements: string;
}): Partial<CapabilityMap> {
  const required: Partial<CapabilityMap> = {};
  if (difficulty.codingComplexity === "high") required.coding = true;
  if (difficulty.reasoningComplexity === "high") required.reasoning = true;
  if (difficulty.researchComplexity === "high") required.research = true;
  if (difficulty.contextRequirements === "large") required.long_context = true;
  return required;
}

export function matchCapabilities(
  modelCaps: CapabilityMap,
  required: Partial<CapabilityMap>
): { matched: boolean; missing: string[] } {
  const missing: string[] = [];
  for (const [key, required_val] of Object.entries(required)) {
    if (required_val === true) {
      const capKey = key as keyof CapabilityMap;
      if (!modelCaps[capKey]) {
        missing.push(key);
      }
    }
  }
  return { matched: missing.length === 0, missing };
}
