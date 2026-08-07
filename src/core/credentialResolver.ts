import type { CredentialRef } from "./types.ts";

export const KNOWN_CREDENTIAL_ENV_NAMES = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "OPENROUTER_API_KEY",
  "MISTRAL_API_KEY",
  "DEEPSEEK_API_KEY",
  "GROQ_API_KEY",
  "GITHUB_TOKEN",
  "HF_TOKEN",
] as const;

export function isValidCredentialEnvName(name: string): boolean {
  return KNOWN_CREDENTIAL_ENV_NAMES.includes(name as typeof KNOWN_CREDENTIAL_ENV_NAMES[number]);
}

export const PROVIDER_ENV_MAP: Record<string, string> = {
  "openai": "OPENAI_API_KEY",
  "mock-openai": "OPENAI_API_KEY",
  "anthropic": "ANTHROPIC_API_KEY",
  "mock-anthropic": "ANTHROPIC_API_KEY",
  "google_gemini": "GEMINI_API_KEY",
  "gemini": "GEMINI_API_KEY",
  "mock-gemini": "GEMINI_API_KEY",
  "openrouter": "OPENROUTER_API_KEY",
  "mock-openrouter": "OPENROUTER_API_KEY",
  "mistral": "MISTRAL_API_KEY",
  "mock-mistral": "MISTRAL_API_KEY",
  "deepseek": "DEEPSEEK_API_KEY",
  "mock-deepseek": "DEEPSEEK_API_KEY",
  "groq": "GROQ_API_KEY",
  "mock-groq": "GROQ_API_KEY",
  "huggingface": "HF_TOKEN",
  "mock-huggingface": "HF_TOKEN",
};

export class CredentialResolver {
  resolve(credentialRef: CredentialRef): string | null {
    if (!credentialRef.enabled) return null;
    if (credentialRef.secretBackend !== "environment") return null;
    if (!isValidCredentialEnvName(credentialRef.secretName)) return null;
    const value = process.env[credentialRef.secretName];
    if (!value || value.trim().length === 0) return null;
    return value;
  }

  resolveForProvider(providerId: string): string | null {
    const envName = PROVIDER_ENV_MAP[providerId.toLowerCase()];
    if (!envName) return null;
    const value = process.env[envName];
    if (!value || value.trim().length === 0) return null;
    return value;
  }

  hasCredential(credentialRef: CredentialRef): boolean {
    return this.resolve(credentialRef) !== null;
  }

  hasProviderCredential(providerId: string): boolean {
    return this.resolveForProvider(providerId) !== null;
  }

  listAvailableProviders(): string[] {
    const available: string[] = [];
    for (const [providerId, envName] of Object.entries(PROVIDER_ENV_MAP)) {
      const val = process.env[envName];
      if (val && val.trim().length > 0) {
        if (!available.includes(providerId)) available.push(providerId);
      }
    }
    return available;
  }
}
