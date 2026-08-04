import type { AccountResource, ModelCatalogEntry, ProviderPolicy, QuotaSnapshot } from "../core/types.ts";
import { MockProvider } from "./mockProvider.ts";

function quota(providerId: string, accountResourceId: string, rpm: number, tpm: number, rpd: number): QuotaSnapshot {
  return {
    quotaSnapshotId: `quota_${accountResourceId}`,
    providerId,
    accountResourceId,
    capturedAt: new Date().toISOString(),
    rpmLimit: rpm,
    tpmLimit: tpm,
    rpdLimit: rpd,
    rpmRemaining: rpm,
    tpmRemaining: tpm,
    rpdRemaining: rpd,
    creditsRemaining: null,
    resetAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    source: "mock",
    confidence: "high"
  };
}

function model(input: Omit<ModelCatalogEntry, "supports" | "available" | "policyStatus"> & Partial<Pick<ModelCatalogEntry, "supports" | "available" | "policyStatus">>): ModelCatalogEntry {
  return {
    supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: true },
    available: true,
    policyStatus: "ALLOWED",
    ...input
  };
}

export function createMockPolicies(): ProviderPolicy[] {
  return [
    {
      providerId: "mock-openai",
      policyStatus: "RESTRICTED",
      multipleAccounts: "RESTRICTED",
      freeQuotaAccumulation: "PROHIBITED",
      apiAutomation: "ALLOWED",
      browserAutomation: "UNKNOWN",
      accountSwitching: "RESTRICTED",
      apiKeyUsage: "RESTRICTED",
      freeTierRestrictions: "Mock only in Phase 1.",
      policyUrls: [],
      evidenceSummary: "Mock representation of OpenAI-compatible provider.",
      lastCheckedAt: "2026-07-30",
      reviewRequiredBeforeUse: false
    },
    {
      providerId: "mock-anthropic",
      policyStatus: "RESTRICTED",
      multipleAccounts: "RESTRICTED",
      freeQuotaAccumulation: "PROHIBITED",
      apiAutomation: "ALLOWED",
      browserAutomation: "UNKNOWN",
      accountSwitching: "RESTRICTED",
      apiKeyUsage: "RESTRICTED",
      freeTierRestrictions: "Mock only in Phase 1.",
      policyUrls: [],
      evidenceSummary: "Mock representation of Anthropic-compatible provider.",
      lastCheckedAt: "2026-07-30",
      reviewRequiredBeforeUse: false
    },
    {
      providerId: "mock-gemini",
      policyStatus: "UNKNOWN",
      multipleAccounts: "UNKNOWN",
      freeQuotaAccumulation: "UNKNOWN",
      apiAutomation: "ALLOWED",
      browserAutomation: "RESTRICTED",
      accountSwitching: "RESTRICTED",
      apiKeyUsage: "RESTRICTED",
      freeTierRestrictions: "Mock only in Phase 1.",
      policyUrls: [],
      evidenceSummary: "Policy intentionally UNKNOWN for tests.",
      lastCheckedAt: "2026-07-30",
      reviewRequiredBeforeUse: true
    },
    {
      providerId: "mock-openrouter",
      policyStatus: "RESTRICTED",
      multipleAccounts: "PROHIBITED",
      freeQuotaAccumulation: "PROHIBITED",
      apiAutomation: "ALLOWED",
      browserAutomation: "RESTRICTED",
      accountSwitching: "PROHIBITED",
      apiKeyUsage: "RESTRICTED",
      freeTierRestrictions: "Mock only in Phase 1.",
      policyUrls: [],
      evidenceSummary: "Mock representation of OpenRouter-compatible gateway.",
      lastCheckedAt: "2026-07-30",
      reviewRequiredBeforeUse: false
    },
    {
      providerId: "mock-local",
      policyStatus: "ALLOWED",
      multipleAccounts: "ALLOWED",
      freeQuotaAccumulation: "ALLOWED",
      apiAutomation: "ALLOWED",
      browserAutomation: "ALLOWED",
      accountSwitching: "ALLOWED",
      apiKeyUsage: "ALLOWED",
      freeTierRestrictions: "Local mock resource.",
      policyUrls: [],
      evidenceSummary: "Local mocked provider does not use external accounts.",
      lastCheckedAt: "2026-07-30",
      reviewRequiredBeforeUse: false
    },
    {
      providerId: "mock-prohibited",
      policyStatus: "PROHIBITED",
      multipleAccounts: "PROHIBITED",
      freeQuotaAccumulation: "PROHIBITED",
      apiAutomation: "PROHIBITED",
      browserAutomation: "PROHIBITED",
      accountSwitching: "PROHIBITED",
      apiKeyUsage: "PROHIBITED",
      freeTierRestrictions: "Blocked for policy tests.",
      policyUrls: [],
      evidenceSummary: "This mock provider must never be selected.",
      lastCheckedAt: "2026-07-30",
      reviewRequiredBeforeUse: false
    }
  ];
}

export function createMockProviders(): MockProvider[] {
  const accounts: AccountResource[] = [
    {
      accountResourceId: "acct_mock_openai",
      providerId: "mock-openai",
      accountIdentifier: "mock-openai-local",
      authenticationMethod: "mock",
      policyStatus: "RESTRICTED",
      enabled: true,
      availableModels: ["mock-openai-cheap", "mock-openai-strong"],
      quota: quota("mock-openai", "acct_mock_openai", 20, 12000, 200),
      lastPolicyVerification: "2026-07-30"
    },
    {
      accountResourceId: "acct_mock_anthropic",
      providerId: "mock-anthropic",
      accountIdentifier: "mock-anthropic-local",
      authenticationMethod: "mock",
      policyStatus: "RESTRICTED",
      enabled: true,
      availableModels: ["mock-anthropic-strong"],
      quota: quota("mock-anthropic", "acct_mock_anthropic", 12, 18000, 120),
      lastPolicyVerification: "2026-07-30"
    },
    {
      accountResourceId: "acct_mock_gemini",
      providerId: "mock-gemini",
      accountIdentifier: "mock-gemini-local",
      authenticationMethod: "mock",
      policyStatus: "UNKNOWN",
      enabled: true,
      availableModels: ["mock-gemini-balanced"],
      quota: quota("mock-gemini", "acct_mock_gemini", 10, 10000, 100),
      lastPolicyVerification: "2026-07-30"
    },
    {
      accountResourceId: "acct_mock_openrouter",
      providerId: "mock-openrouter",
      accountIdentifier: "mock-openrouter-local",
      authenticationMethod: "mock",
      policyStatus: "RESTRICTED",
      enabled: true,
      availableModels: ["mock-openrouter-cheap"],
      quota: quota("mock-openrouter", "acct_mock_openrouter", 8, 6000, 50),
      lastPolicyVerification: "2026-07-30"
    },
    {
      accountResourceId: "acct_mock_local",
      providerId: "mock-local",
      accountIdentifier: "local-models",
      authenticationMethod: "local",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: ["mock-local-small"],
      quota: quota("mock-local", "acct_mock_local", 100, 5000, 1000),
      lastPolicyVerification: "2026-07-30"
    },
    {
      accountResourceId: "acct_mock_prohibited",
      providerId: "mock-prohibited",
      accountIdentifier: "blocked-provider",
      authenticationMethod: "mock",
      policyStatus: "PROHIBITED",
      enabled: true,
      availableModels: ["mock-prohibited-model"],
      quota: quota("mock-prohibited", "acct_mock_prohibited", 100, 100000, 1000),
      lastPolicyVerification: "2026-07-30"
    }
  ];

  return [
    new MockProvider("mock-openai", "openai", accounts[0], [
      model({
        modelId: "mock-openai-cheap",
        providerId: "mock-openai",
        providerKind: "openai",
        displayName: "Mock OpenAI Cheap",
        taskTypes: ["simple", "summary", "formatting"],
        contextWindowTokens: 8000,
        inputCostPerMillion: 0.1,
        outputCostPerMillion: 0.4,
        latencyMs: 120,
        qualityScore: 0.62,
        reliabilityScore: 0.96,
        supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: false }
      }),
      model({
        modelId: "mock-openai-strong",
        providerId: "mock-openai",
        providerKind: "openai",
        displayName: "Mock OpenAI Strong",
        taskTypes: ["coding", "architecture", "complex"],
        contextWindowTokens: 32000,
        inputCostPerMillion: 1.0,
        outputCostPerMillion: 4.0,
        latencyMs: 420,
        qualityScore: 0.9,
        reliabilityScore: 0.95
      })
    ]),
    new MockProvider("mock-anthropic", "anthropic", accounts[1], [
      model({
        modelId: "mock-anthropic-strong",
        providerId: "mock-anthropic",
        providerKind: "anthropic",
        displayName: "Mock Anthropic Strong",
        taskTypes: ["coding", "architecture", "writing", "complex"],
        contextWindowTokens: 40000,
        inputCostPerMillion: 0.9,
        outputCostPerMillion: 4.5,
        latencyMs: 460,
        qualityScore: 0.91,
        reliabilityScore: 0.94
      })
    ]),
    new MockProvider("mock-gemini", "google_gemini", accounts[2], [
      model({
        modelId: "mock-gemini-balanced",
        providerId: "mock-gemini",
        providerKind: "google_gemini",
        displayName: "Mock Gemini Balanced",
        taskTypes: ["coding", "research", "summary"],
        contextWindowTokens: 30000,
        inputCostPerMillion: 0.3,
        outputCostPerMillion: 1.0,
        latencyMs: 260,
        qualityScore: 0.78,
        reliabilityScore: 0.92,
        policyStatus: "UNKNOWN"
      })
    ]),
    new MockProvider("mock-openrouter", "openrouter", accounts[3], [
      model({
        modelId: "mock-openrouter-cheap",
        providerId: "mock-openrouter",
        providerKind: "openrouter",
        displayName: "Mock OpenRouter Cheap",
        taskTypes: ["simple", "summary"],
        contextWindowTokens: 12000,
        inputCostPerMillion: 0.05,
        outputCostPerMillion: 0.2,
        latencyMs: 180,
        qualityScore: 0.58,
        reliabilityScore: 0.89,
        supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: false }
      })
    ]),
    new MockProvider("mock-local", "local", accounts[4], [
      model({
        modelId: "mock-local-small",
        providerId: "mock-local",
        providerKind: "local",
        displayName: "Mock Local Small",
        taskTypes: ["simple", "summary", "private"],
        contextWindowTokens: 4096,
        inputCostPerMillion: 0,
        outputCostPerMillion: 0,
        latencyMs: 800,
        qualityScore: 0.46,
        reliabilityScore: 0.98,
        supports: { tools: true, structuredOutput: true, vision: false, citations: false, code: false }
      })
    ]),
    new MockProvider("mock-prohibited", "future", accounts[5], [
      model({
        modelId: "mock-prohibited-model",
        providerId: "mock-prohibited",
        providerKind: "future",
        displayName: "Mock Prohibited Model",
        taskTypes: ["simple", "coding", "complex"],
        contextWindowTokens: 100000,
        inputCostPerMillion: 0,
        outputCostPerMillion: 0,
        latencyMs: 10,
        qualityScore: 1,
        reliabilityScore: 1,
        policyStatus: "PROHIBITED"
      })
    ])
  ];
}
