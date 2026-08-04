/**
 * AI OS Desktop — provider API-key credentials.
 *
 * Single integration point between the first-run setup UI and the existing
 * credential architecture:
 *  - Values are stored in the existing SecretStore (Windows DPAPI on
 *    production; MemorySecretStore = session-only fallback, never a
 *    plaintext file). No new credential system is introduced.
 *  - At runtime the provider adapters and the CredentialResolver read
 *    credentials from the process environment (the existing mechanism), so
 *    stored values are bridged into process.env at startup (without
 *    overwriting externally set environment variables, which keep
 *    precedence).
 *  - This module never logs, writes or returns a secret value in any view.
 */

import { DpapiSecretStore, MemorySecretStore, type SecretStore } from "./credentialStore.ts";

export interface SetupProviderFact {
  providerId: string;
  envName: string;
}

/** Cloud providers with an API key in the first-run setup screen. */
export const SETUP_CLOUD_PROVIDERS: SetupProviderFact[] = [
  { providerId: "gemini", envName: "GEMINI_API_KEY" },
  { providerId: "openai", envName: "OPENAI_API_KEY" },
  { providerId: "anthropic", envName: "ANTHROPIC_API_KEY" },
  { providerId: "openrouter", envName: "OPENROUTER_API_KEY" },
  { providerId: "mistral", envName: "MISTRAL_API_KEY" },
  { providerId: "deepseek", envName: "DEEPSEEK_API_KEY" },
  { providerId: "groq", envName: "GROQ_API_KEY" },
];

/** Local runtimes never require an API key. */
export const SETUP_LOCAL_RUNTIMES = [
  { runtimeId: "ollama", requiresKey: false },
  { runtimeId: "lmstudio", requiresKey: false },
] as const;

export function setupFactFor(providerId: string): SetupProviderFact | undefined {
  return SETUP_CLOUD_PROVIDERS.find((fact) => fact.providerId === providerId);
}

export const SETUP_API_KEY_MAX_LENGTH = 512;

function secretKeyFor(providerId: string): string {
  return `aios:apikey:${providerId}`;
}

export class ProviderCredentialStore {
  private store: SecretStore;
  private readonly root: string;
  private readonly bridgedEnv = new Set<string>();

  constructor(root: string, store?: SecretStore) {
    this.root = root;
    this.store = store ?? new MemorySecretStore();
  }

  get backend(): "dpapi" | "session" {
    return this.store.backend === "dpapi" ? "dpapi" : "session";
  }

  /** Probe the secure backend; fall back to session-only when unavailable. */
  async init(): Promise<"dpapi" | "session"> {
    const candidate = new DpapiSecretStore(this.root);
    if (await candidate.probe()) {
      this.store = candidate;
    } else {
      this.store = new MemorySecretStore();
    }
    return this.backend;
  }

  async hasSecret(providerId: string): Promise<boolean> {
    if (!setupFactFor(providerId)) return false;
    return (await this.store.get(secretKeyFor(providerId))) !== null;
  }

  async getSecret(providerId: string): Promise<string | null> {
    if (!setupFactFor(providerId)) return null;
    return this.store.get(secretKeyFor(providerId));
  }

  /** Persist a provider key in the SecretStore. Never logs the value. */
  async setSecret(providerId: string, value: string): Promise<void> {
    const fact = setupFactFor(providerId);
    if (!fact) throw new Error(`unsupported_provider:${providerId}`);
    await this.store.set(secretKeyFor(providerId), value);
  }

  async clearSecret(providerId: string): Promise<void> {
    await this.store.delete(secretKeyFor(providerId));
  }

  isEnvConfigured(providerId: string): boolean {
    const fact = setupFactFor(providerId);
    if (!fact) return false;
    return Boolean(process.env[fact.envName] && process.env[fact.envName]!.trim().length > 0);
  }

  /** Providers with a usable credential today: environment or stored value. */
  async configuredProviders(): Promise<string[]> {
    const configured: string[] = [];
    for (const fact of SETUP_CLOUD_PROVIDERS) {
      if (this.isEnvConfigured(fact.providerId) || (await this.hasSecret(fact.providerId))) {
        configured.push(fact.providerId);
      }
    }
    return configured;
  }

  /**
   * Bridge stored secrets into the process environment (the mechanism the
   * provider adapters already read). Existing environment variables keep
   * precedence — nothing stored here overrides them.
   */
  async bridgeToEnv(): Promise<string[]> {
    const bridged: string[] = [];
    for (const fact of SETUP_CLOUD_PROVIDERS) {
      if (process.env[fact.envName] && process.env[fact.envName]!.trim().length > 0) continue;
      const stored = await this.store.get(secretKeyFor(fact.providerId));
      if (!stored || stored.trim().length === 0) continue;
      process.env[fact.envName] = stored;
      this.bridgedEnv.add(fact.envName);
      bridged.push(fact.providerId);
    }
    return bridged;
  }

  /** Explicitly set the runtime env value (UI save path) and track it. */
  setEnv(providerId: string, value: string): void {
    const fact = setupFactFor(providerId);
    if (!fact) return;
    process.env[fact.envName] = value;
    this.bridgedEnv.add(fact.envName);
  }

  /** Remove the runtime env value ONLY when it was bridged from the store. */
  clearEnv(providerId: string): void {
    const fact = setupFactFor(providerId);
    if (!fact) return;
    if (this.bridgedEnv.has(fact.envName)) {
      delete process.env[fact.envName];
      this.bridgedEnv.delete(fact.envName);
    }
  }

  /** Clear a provider credential (store + bridged env). External env stays. */
  async clearProvider(providerId: string): Promise<void> {
    await this.clearSecret(providerId);
    this.clearEnv(providerId);
  }
}
