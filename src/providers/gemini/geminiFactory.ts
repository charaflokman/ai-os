import process from "node:process";
import type { AccountResource, CredentialRef, ProviderPolicy } from "../../core/types.ts";
import { GeminiProvider } from "./geminiProvider.ts";
import { getGeminiModelConfigs } from "./geminiModels.ts";

export function getGeminiApiKey(): string | null {
  return process.env.GEMINI_API_KEY?.trim() || null;
}

export function createGeminiAccount(providerId: string): AccountResource {
  return {
    accountResourceId: `acct_${providerId}`,
    providerId,
    accountIdentifier: "gemini-api",
    authenticationMethod: "api_key",
    policyStatus: "UNKNOWN",
    enabled: true,
    availableModels: getGeminiModelConfigs().map((m) => m.modelId),
    quota: null,
    lastPolicyVerification: null,
  };
}

export function createGeminiCredentialRef(providerId: string): CredentialRef {
  const accountResourceId = createGeminiAccount(providerId).accountResourceId;
  return {
    credentialRefId: `cred_${accountResourceId}`,
    providerId,
    accountResourceId,
    secretBackend: "environment",
    secretName: "GEMINI_API_KEY",
    scopeSummary: "Gemini API key from environment only.",
    createdAt: null,
    rotatedAt: null,
    enabled: true,
  };
}

export function createGeminiPolicy(providerId = "gemini"): ProviderPolicy {
  return {
    providerId,
    policyStatus: "UNKNOWN",
    multipleAccounts: "UNKNOWN",
    freeQuotaAccumulation: "PROHIBITED",
    apiAutomation: "ALLOWED",
    browserAutomation: "RESTRICTED",
    accountSwitching: "RESTRICTED",
    apiKeyUsage: "RESTRICTED",
    freeTierRestrictions: "Human review required before enabling. No free-quota accumulation or multi-account bypass.",
    policyUrls: [],
    evidenceSummary: "Google Gemini policy is UNKNOWN pending human review.",
    lastCheckedAt: "2026-07-30",
    reviewRequiredBeforeUse: true,
  };
}

export function createGeminiProvider(providerId = "gemini", envName = "GEMINI_API_KEY", account: AccountResource = createGeminiAccount(providerId)): GeminiProvider {
  const apiKey = process.env[envName]?.trim() || null;
  return new GeminiProvider(providerId, apiKey, account, []);
}
