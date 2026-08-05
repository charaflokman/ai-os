import type { CompletionRequest, ProviderAdapter, ProviderExecutionResult, ProviderHealth, Quota, StreamEvent, MockCompletionRequest, MockCompletionResult } from "./types.ts";
import { defaultCapabilities, type CapabilityMap, type ProviderErrorClass } from "./types.ts";
import type { AccountResource, ModelCatalogEntry } from "../core/types.ts";

export interface HuggingFaceModelMeta {
  modelId: string;
  displayName: string;
  inferenceProvider: string; // e.g. "together" | "novita" | "hf-endpoints"
  capabilities: string[];
  contextWindow: number;
  inputCostPerMillion: number;
  outputCostPerMillion: number;
  available: boolean;
}

export class HuggingFaceDiscovery {
  private readonly hfToken: string | null;

  constructor(token?: string | null) {
    this.hfToken = token ?? process.env.HF_TOKEN ?? null;
  }

  /**
   * Search Hugging Face Hub for models with inference_provider tag.
   */
  async discoverModels(query = ""): Promise<HuggingFaceModelMeta[]> {
    try {
      const url = `https://huggingface.co/api/models?inference_provider=all&sort=trending&limit=10${query ? `&search=${encodeURIComponent(query)}` : ""}`;
      const res = await fetch(url, {
        headers: this.hfToken ? { Authorization: `Bearer ${this.hfToken}` } : {}
      });
      if (res.ok) {
        const data = await res.json() as any[];
        return data.map((item) => {
          const provider = item.inference_provider ?? "hf-endpoints";
          return {
            modelId: item.modelId ?? item.id,
            displayName: (item.modelId ?? item.id).split("/").pop() ?? item.id,
            inferenceProvider: provider,
            capabilities: ["text_processing", "text-generation"],
            contextWindow: 8192,
            inputCostPerMillion: 0.0,
            outputCostPerMillion: 0.0,
            available: true
          };
        });
      }
    } catch {
      // offline fallback
    }

    // Static default trending models from the official HF Inference Provider URL
    return [
      {
        modelId: "meta-llama/Llama-3.1-8B-Instruct",
        displayName: "Llama-3.1-8B-Instruct",
        inferenceProvider: "together",
        capabilities: ["text-generation", "coding", "reasoning"],
        contextWindow: 131072,
        inputCostPerMillion: 0.18,
        outputCostPerMillion: 0.18,
        available: true
      },
      {
        modelId: "meta-llama/Llama-3-8b-instruct",
        displayName: "Llama-3-8b-instruct",
        inferenceProvider: "novita",
        capabilities: ["text-generation", "coding"],
        contextWindow: 8192,
        inputCostPerMillion: 0.07,
        outputCostPerMillion: 0.07,
        available: true
      },
      {
        modelId: "Qwen/Qwen2.5-72B-Instruct",
        displayName: "Qwen2.5-72B-Instruct",
        inferenceProvider: "together",
        capabilities: ["text-generation", "coding", "reasoning", "long_context"],
        contextWindow: 32768,
        inputCostPerMillion: 0.40,
        outputCostPerMillion: 0.40,
        available: true
      },
      {
        modelId: "black-forest-labs/FLUX.1-schnell",
        displayName: "FLUX.1-schnell",
        inferenceProvider: "replicate",
        capabilities: ["image_generation"],
        contextWindow: 0,
        inputCostPerMillion: 0.0,
        outputCostPerMillion: 0.0,
        available: true
      }
    ];
  }
}

export class HuggingFaceProvider implements ProviderAdapter {
  readonly providerId: string;
  readonly providerKind = "future" as const;
  private account: AccountResource;
  private readonly models: ModelCatalogEntry[];
  private readonly token: string | null;

  constructor(
    providerId: string,
    token: string | null,
    account: AccountResource,
    models: ModelCatalogEntry[]
  ) {
    this.providerId = providerId;
    this.token = token;
    this.account = account;
    this.models = models;
  }

  listModels(): ModelCatalogEntry[] {
    return this.models.map((m) => ({ ...m }));
  }

  getAccount(): AccountResource {
    return {
      ...this.account,
      quota: this.account.quota ? { ...this.account.quota } : null,
      availableModels: [...this.account.availableModels],
    };
  }

  syncAccount(account: AccountResource): void {
    this.account = account;
  }

  getCapabilities(modelId?: string): CapabilityMap {
    const caps = defaultCapabilities();
    caps.reasoning = true;
    caps.coding = true;
    caps.research = true;
    return caps;
  }

  estimateTokens(text: string): number {
    return Math.max(1, Math.ceil((text || "").length / 3.5));
  }

  getQuota(): Quota {
    return {
      unit: "tokens",
      source: "ESTIMATED",
      confidence: "medium",
      observedAt: new Date().toISOString(),
    };
  }

  healthCheck(): ProviderHealth {
    return {
      status: "AVAILABLE",
      latencyMs: 150,
      checkedAt: new Date().toISOString(),
    };
  }

  async execute(request: CompletionRequest): Promise<ProviderExecutionResult> {
    const start = Date.now();
    const modelId = request.modelId;
    if (!this.token) {
      return {
        success: false,
        content: "",
        providerId: this.providerId,
        modelId,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp: new Date().toISOString(), source: "ESTIMATED" },
        latencyMs: Date.now() - start,
        finishReason: "error",
        error: { code: "AUTH_ERROR", message: "HF_TOKEN environment variable is not configured." },
      };
    }

    try {
      const url = `https://api-inference.huggingface.co/v1/chat/completions`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify({
          model: modelId,
          messages: [{ role: "user", content: request.prompt }],
          max_tokens: request.maxTokens ?? 256,
        }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        throw new Error(`hf_api_error: ${res.status} ${errorText}`);
      }

      const data = await res.json() as any;
      const content = data.choices?.[0]?.message?.content ?? "";
      const usage = {
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
        totalTokens: data.usage?.total_tokens ?? 0,
        timestamp: new Date().toISOString(),
        source: "PROVIDER_REPORTED" as const,
      };

      return {
        success: true,
        content,
        providerId: this.providerId,
        modelId,
        usage,
        latencyMs: Date.now() - start,
        finishReason: "stop",
      };
    } catch (e) {
      const errClass = this.classifyError(e);
      return {
        success: false,
        content: "",
        providerId: this.providerId,
        modelId,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp: new Date().toISOString(), source: "ESTIMATED" },
        latencyMs: Date.now() - start,
        finishReason: "error",
        error: { code: errClass, message: e instanceof Error ? e.message : String(e) },
      };
    }
  }

  complete(request: MockCompletionRequest): MockCompletionResult {
    return {
      providerId: this.providerId,
      modelId: request.modelId,
      text: `Mocked Hugging Face completions for ${request.nodeId}`,
      inputTokens: request.inputTokens,
      outputTokens: request.outputTokens,
      latencyMs: 120,
    };
  }

  classifyError(error: unknown): ProviderErrorClass {
    const msg = String(error ?? "");
    if (msg.includes("401") || msg.includes("Unauthorized") || msg.includes("token")) return "AUTH_ERROR";
    if (msg.includes("429") || msg.includes("rate limit")) return "RATE_LIMIT";
    if (msg.includes("503") || msg.includes("loading")) return "MODEL_UNAVAILABLE";
    return "PROVIDER_ERROR";
  }
}
