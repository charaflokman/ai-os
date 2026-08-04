import process from "node:process";
import type { AccountResource, CredentialRef, ProviderPolicy } from "../../core/types.ts";
import { OpenAIProvider } from "./openaiProvider.ts";
import { getOpenAIModelConfigs } from "./openaiModels.ts";

export function getOpenAIApiKey(): string | null {
  return process.env.OPENAI_API_KEY?.trim() || null;
}

export function createOpenAIAccount(providerId: string): AccountResource {
  return {
    accountResourceId: `acct_${providerId}`,
    providerId,
    accountIdentifier: "openai-api",
    authenticationMethod: "api_key",
    policyStatus: "UNKNOWN",
    enabled: true,
    availableModels: getOpenAIModelConfigs().map((m) => m.modelId),
    quota: null,
    lastPolicyVerification: null,
  };
}

export function createOpenAICredentialRef(providerId: string): CredentialRef {
  const accountResourceId = createOpenAIAccount(providerId).accountResourceId;
  return {
    credentialRefId: `cred_${accountResourceId}`,
    providerId,
    accountResourceId,
    secretBackend: "environment",
    secretName: "OPENAI_API_KEY",
    scopeSummary: "OpenAI platform API key from environment only.",
    createdAt: null,
    rotatedAt: null,
    enabled: true,
  };
}

export function createOpenAIPolicy(providerId = "openai"): ProviderPolicy {
  return {
    providerId,
    policyStatus: "UNKNOWN",
    multipleAccounts: "RESTRICTED",
    freeQuotaAccumulation: "PROHIBITED",
    apiAutomation: "ALLOWED",
    browserAutomation: "UNKNOWN",
    accountSwitching: "RESTRICTED",
    apiKeyUsage: "RESTRICTED",
    freeTierRestrictions: "تخضع الاستخدام لطبقات حد الاستخدام (usage tiers). لا يُسمح بتجميع حسابات للتحايل على حدود الطبقة المجانية.",
    policyUrls: [],
    evidenceSummary: "OpenAI policy is UNKNOWN pending human review. Platform API keys only.",
    lastCheckedAt: "2026-07-30",
    reviewRequiredBeforeUse: true,
  };
}

export function createOpenAIProvider(providerId = "openai", envName = "OPENAI_API_KEY", account: AccountResource = createOpenAIAccount(providerId)): OpenAIProvider {
  const apiKey = process.env[envName]?.trim() || null;
  return new OpenAIProvider(providerId, apiKey, account, []);
}
