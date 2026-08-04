import type { AccountResource, CredentialRef, ProviderPolicy } from "../../core/types.ts";
import { LocalOllamaProvider } from "./ollamaProvider.ts";
import { getOllamaModelConfigs } from "./ollamaModels.ts";

export function createOllamaAccount(providerId: string): AccountResource {
  return {
    accountResourceId: `acct_${providerId}`,
    providerId,
    accountIdentifier: "local-ollama",
    authenticationMethod: "local",
    policyStatus: "UNKNOWN",
    enabled: true,
    availableModels: getOllamaModelConfigs().map((m) => m.modelId),
    quota: null,
    lastPolicyVerification: null,
  };
}

export function createOllamaPolicy(providerId = "local"): ProviderPolicy {
  return {
    providerId,
    policyStatus: "UNKNOWN",
    multipleAccounts: "RESTRICTED",
    freeQuotaAccumulation: "ALLOWED",
    apiAutomation: "ALLOWED",
    browserAutomation: "ALLOWED",
    accountSwitching: "RESTRICTED",
    apiKeyUsage: "PROHIBITED",
    freeTierRestrictions: "لا توجد حصص قياسية؛ يعمل المحرك محلياً بالكامل دون مفاتيح أو تكاليف خارجية.",
    policyUrls: [],
    evidenceSummary: "Local Ollama daemon policy is UNKNOWN pending human review; no external provider terms apply.",
    lastCheckedAt: "2026-07-30",
    reviewRequiredBeforeUse: true,
  };
}

export function createOllamaProvider(providerId = "local"): LocalOllamaProvider {
  const account = createOllamaAccount(providerId);
  return new LocalOllamaProvider(providerId, account, []);
}
