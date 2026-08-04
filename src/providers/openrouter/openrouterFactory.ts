import type { AccountResource, CredentialRef, ProviderPolicy } from "../../core/types.ts";
import { OpenRouterProvider } from "./openrouterProvider.ts";
import { getOpenRouterModelConfigs } from "./openrouterModels.ts";

export function createOpenRouterAccount(providerId: string): AccountResource {
  return {
    accountResourceId: `acct_${providerId}`,
    providerId,
    accountIdentifier: "openrouter-api",
    authenticationMethod: "api_key",
    policyStatus: "UNKNOWN",
    enabled: true,
    availableModels: getOpenRouterModelConfigs().map((m) => m.modelId),
    quota: null,
    lastPolicyVerification: null,
  };
}

export function createOpenRouterCredentialRef(providerId: string): CredentialRef {
  const accountResourceId = createOpenRouterAccount(providerId).accountResourceId;
  return {
    credentialRefId: `cred_${accountResourceId}`,
    providerId,
    accountResourceId,
    secretBackend: "environment",
    secretName: "OPENROUTER_API_KEY",
    scopeSummary: "OpenRouter bearer token from environment only.",
    createdAt: null,
    rotatedAt: null,
    enabled: true,
  };
}

export function createOpenRouterPolicy(providerId = "openrouter"): ProviderPolicy {
  return {
    providerId,
    policyStatus: "UNKNOWN",
    multipleAccounts: "PROHIBITED",
    freeQuotaAccumulation: "PROHIBITED",
    apiAutomation: "ALLOWED",
    browserAutomation: "RESTRICTED",
    accountSwitching: "PROHIBITED",
    apiKeyUsage: "RESTRICTED",
    freeTierRestrictions: "تخضع النماذج المجانية لحدود الطلبات وحدود DDoS. يحظر إنشاء حسابات متعددة للتحايل على الحصص.",
    policyUrls: [],
    evidenceSummary: "OpenRouter policy is UNKNOWN pending human review. Single account per user/org.",
    lastCheckedAt: "2026-07-30",
    reviewRequiredBeforeUse: true,
  };
}

export function createOpenRouterProvider(providerId = "openrouter", envName = "OPENROUTER_API_KEY", account: AccountResource = createOpenRouterAccount(providerId)): OpenRouterProvider {
  const apiKey = process.env[envName]?.trim() || null;
  return new OpenRouterProvider(providerId, apiKey, account, []);
}
