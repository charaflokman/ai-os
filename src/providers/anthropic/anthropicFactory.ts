import process from "node:process";
import type { AccountResource, CredentialRef, ProviderPolicy } from "../../core/types.ts";
import { AnthropicProvider } from "./anthropicProvider.ts";
import { getAnthropicModelConfigs } from "./anthropicModels.ts";

export function getAnthropicApiKey(): string | null {
  return process.env.ANTHROPIC_API_KEY?.trim() || null;
}

export function createAnthropicAccount(providerId: string): AccountResource {
  return {
    accountResourceId: `acct_${providerId}`,
    providerId,
    accountIdentifier: "anthropic-api",
    authenticationMethod: "api_key",
    policyStatus: "UNKNOWN",
    enabled: true,
    availableModels: getAnthropicModelConfigs().map((m) => m.modelId),
    quota: null,
    lastPolicyVerification: null,
  };
}

export function createAnthropicCredentialRef(providerId: string): CredentialRef {
  const accountResourceId = createAnthropicAccount(providerId).accountResourceId;
  return {
    credentialRefId: `cred_${accountResourceId}`,
    providerId,
    accountResourceId,
    secretBackend: "environment",
    secretName: "ANTHROPIC_API_KEY",
    scopeSummary: "Anthropic Console API key from environment only.",
    createdAt: null,
    rotatedAt: null,
    enabled: true,
  };
}

export function createAnthropicPolicy(providerId = "anthropic"): ProviderPolicy {
  return {
    providerId,
    policyStatus: "UNKNOWN",
    multipleAccounts: "RESTRICTED",
    freeQuotaAccumulation: "PROHIBITED",
    apiAutomation: "ALLOWED",
    browserAutomation: "UNKNOWN",
    accountSwitching: "RESTRICTED",
    apiKeyUsage: "RESTRICTED",
    freeTierRestrictions: "لا يوجد طبقة مجانية دائمة؛ يلزم رصيد مسبق الدفع عبر Console API. لا يُسمح بتجميع حسابات للتحايل على الحصص.",
    policyUrls: [],
    evidenceSummary: "Anthropic policy is UNKNOWN pending human review. Console API keys only.",
    lastCheckedAt: "2026-07-30",
    reviewRequiredBeforeUse: true,
  };
}

export function createAnthropicProvider(providerId = "anthropic", envName = "ANTHROPIC_API_KEY", account: AccountResource = createAnthropicAccount(providerId)): AnthropicProvider {
  const apiKey = process.env[envName]?.trim() || null;
  return new AnthropicProvider(providerId, apiKey, account, []);
}
