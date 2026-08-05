import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { writeJsonAtomic, readJsonStrict } from "./atomicStore.ts";
import { WORKSPACE_META_DIR } from "./manifest.ts";
import { CredentialResolver, PROVIDER_ENV_MAP } from "./credentialResolver.ts";
import { pricingTierFor } from "./pricing.ts";
import { CONNECTION_FACTS } from "./providerDiscovery.ts";
import type { PricingTier } from "./pricing.ts";
import type { AccountResource, CredentialRef } from "./types.ts";

/**
 * Phase 16 — unified AI account manager.
 *
 * Provider-agnostic account registry: every AI provider account is described
 * by the same shape (provider, non-secret account identifier, auth method,
 * enabled, availability, credential presence, pricing tier, verification
 * state). The manager NEVER stores credential values — only environment
 * variable NAMES + a presence flag (SET/NOT SET). Google identity (login) is
 * a separate layer and never creates or alters AI accounts.
 *
 * Persistence (.ai-os/accounts.json) holds registry metadata only — no
 * secrets by construction (values never enter this module).
 */
export const ACCOUNTS_FILE = "accounts.json";
export const EXTRA_ACCOUNT_ENV_SUFFIX = "_ACCT_";

export type OfficialAuthKind = "api_key" | "oauth" | "local" | "mock" | "unsupported";

export interface OfficialAuthFact {
  kind: OfficialAuthKind;
  official: boolean;
  envName: string | null;
  multipleAccounts: boolean;
  note: string;
}

/** Official authentication mechanisms per provider (E). Nothing invented. */
export const OFFICIAL_AUTH_FACTS: Record<string, OfficialAuthFact> = {
  huggingface: {
    kind: "api_key",
    official: true,
    envName: "HF_TOKEN",
    multipleAccounts: true,
    note: "Hugging Face Inference API token — official mechanism.",
  },
  gemini: {
    kind: "api_key",
    official: true,
    envName: "GEMINI_API_KEY",
    multipleAccounts: true,
    note: "Gemini API key — official mechanism (no invented OAuth).",
  },
  openai: {
    kind: "api_key",
    official: true,
    envName: "OPENAI_API_KEY",
    multipleAccounts: true,
    note: "OpenAI platform API key — official mechanism.",
  },
  anthropic: {
    kind: "api_key",
    official: true,
    envName: "ANTHROPIC_API_KEY",
    multipleAccounts: true,
    note: "Anthropic API key — official mechanism.",
  },
  openrouter: {
    kind: "api_key",
    official: true,
    envName: "OPENROUTER_API_KEY",
    multipleAccounts: true,
    note: "OpenRouter API key — official mechanism.",
  },
  mistral: {
    kind: "api_key",
    official: true,
    envName: "MISTRAL_API_KEY",
    multipleAccounts: true,
    note: "Mistral API key — official mechanism.",
  },
  deepseek: {
    kind: "api_key",
    official: true,
    envName: "DEEPSEEK_API_KEY",
    multipleAccounts: true,
    note: "DeepSeek API key — official mechanism.",
  },
  groq: {
    kind: "api_key",
    official: true,
    envName: "GROQ_API_KEY",
    multipleAccounts: true,
    note: "Groq API key — official mechanism.",
  },
  local: {
    kind: "local",
    official: true,
    envName: null,
    multipleAccounts: false,
    note: "Local Ollama daemon — local service authentication, no key.",
  },
  "google-identity": {
    kind: "oauth",
    official: true,
    envName: null,
    multipleAccounts: false,
    note: "Google OAuth (PKCE) — user login to THIS app only, never AI auth.",
  },
};

export interface AccountRegistration {
  providerId: string;
  accountResourceId: string;
  accountIdentifier: string;
  authenticationMethod: "api_key" | "oauth" | "local" | "mock";
  envName: string | null;
  enabled: boolean;
  registeredAt: string;
  lastVerified: string | null;
  /** Phase 17 — credential source. "env" = env-backed (Phase 16);
   *  "secret_store" = OAuth-backed (value in the SecretStore, key NAME
   *  stored here only); "local" = local daemon. */
  credentialKind?: "env" | "secret_store" | "local";
  /** Phase 17 — SecretStore key NAME for OAuth-backed credentials. The
   *  value never enters this module or accounts.json (by construction). */
  secretStoreKey?: string | null;
}

export interface ManagedAccountView {
  providerId: string;
  accountResourceId: string;
  accountIdentifier: string;
  authenticationMethod: string;
  authKind: OfficialAuthKind;
  envName: string | null;
  credentialPresent: boolean;
  enabled: boolean;
  pricingTier: PricingTier;
  official: boolean;
  multipleAccounts: boolean;
  health: "available" | "unavailable" | "unknown";
  quota: { source: string; rpmRemaining: number | null; tpmRemaining: number | null } | null;
  lastVerified: string | null;
  registeredAt: string | null;
  note: string;
}

export const ACCOUNT_ENV_NAME_RE = /^(OPENAI|ANTHROPIC|GEMINI|GOOGLE|OPENROUTER|MISTRAL|DEEPSEEK|GROQ)_API_KEY(_[A-Z0-9_]{1,32})?$|^HF_TOKEN(_[A-Z0-9_]{1,32})?$/;

export function isValidAccountEnvName(name: string): boolean {
  return ACCOUNT_ENV_NAME_RE.test(name);
}

export class AiAccountManager {
  private readonly root: string;
  private readonly resolver: CredentialResolver;
  private registrations: AccountRegistration[] = [];
  private loaded = false;
  /** Phase 17 — presence cache for SecretStore-backed (OAuth) credentials.
   *  Populated by the connection layer (connect/verify/load); never holds
   *  values, only booleans. Defaults to false (safe: unauthenticated
   *  accounts are excluded from routing until proven present). */
  private secretPresence: (secretStoreKey: string) => boolean = () => false;

  constructor(root: string, deps: { resolver?: CredentialResolver } = {}) {
    this.root = root;
    this.resolver = deps.resolver ?? new CredentialResolver();
  }

  /** Phase 17 — bind the async-presence resolver of the connection layer. */
  bindSecretPresence(presence: (secretStoreKey: string) => boolean): void {
    this.secretPresence = presence;
  }

  async load(): Promise<AccountRegistration[]> {
    const result = await readJsonStrict<{ accounts: AccountRegistration[] }>(this.accountsPath());
    if (result.ok && Array.isArray(result.value.accounts)) {
      this.registrations = result.value.accounts.filter((entry) => entry && typeof entry.accountResourceId === "string");
    }
    this.loaded = true;
    return this.registrations.map((entry) => ({ ...entry }));
  }

  async save(): Promise<void> {
    await mkdir(join(this.root, WORKSPACE_META_DIR), { recursive: true });
    await writeJsonAtomic(this.accountsPath(), { accounts: this.registrations });
  }

  listRegistrations(): AccountRegistration[] {
    return this.registrations.map((entry) => ({ ...entry }));
  }

  /** Register an additional account for a provider (D). envName defaults to
   *  the provider's base env var; a documented suffixed name
   *  (`<BASE>_ACCT_<LABEL>`) selects a second account's key from the
   *  environment. Only the NAME is stored — never the value. */
  async register(input: { providerId: string; accountIdentifier?: string; envName?: string }): Promise<AccountRegistration> {
    await this.ensureLoaded();
    const providerId = input.providerId.toLowerCase();
    const fact = OFFICIAL_AUTH_FACTS[providerId];
    if (!fact) {
      throw new Error(`unsupported_provider:${input.providerId}`);
    }
    if (fact.kind !== "api_key" && fact.kind !== "local") {
      throw new Error(`provider_auth_not_registrable:${providerId}:${fact.note}`);
    }
    if (!fact.multipleAccounts) {
      throw new Error(`multi_account_unsupported:${providerId}`);
    }
    const baseEnvName = fact.envName;
    const envName = (input.envName ?? baseEnvName) as string;
    if (!isValidAccountEnvName(envName)) {
      throw new Error(`invalid_account_env_name:${envName}`);
    }
    if (this.registrations.some((r) => r.providerId === providerId && r.envName === envName)) {
      throw new Error(`account_already_registered:${providerId}:${envName}`);
    }
    const index = this.registrations.filter((r) => r.providerId === providerId).length + 1;
    const accountResourceId = `acct_${providerId}_extra_${index}`;
    if (this.registrations.some((r) => r.accountResourceId === accountResourceId)) {
      throw new Error(`account_already_registered:${accountResourceId}`);
    }
    const registration: AccountRegistration = {
      providerId,
      accountResourceId,
      accountIdentifier: input.accountIdentifier ?? `${providerId}-account-${index}`,
      authenticationMethod: fact.kind === "local" ? "local" : "api_key",
      envName,
      enabled: true,
      registeredAt: new Date().toISOString(),
      lastVerified: null,
    };
    this.registrations.push(registration);
    await this.save();
    return { ...registration };
  }

  /** Phase 17 — register an OAuth-backed account (official OAuth connect).
   *  Stores only the SecretStore KEY NAME — never the credential value.
   *  Only providers with an officially documented OAuth are accepted. */
  async registerOauth(input: { providerId: string; accountIdentifier: string; secretStoreKey: string; registeredAt?: string }): Promise<AccountRegistration> {
    await this.ensureLoaded();
    const providerId = input.providerId.toLowerCase();
    const fact = OFFICIAL_AUTH_FACTS[providerId];
    const connectionFact = CONNECTION_FACTS[providerId];
    if (!fact || !connectionFact) {
      throw new Error(`unsupported_provider:${input.providerId}`);
    }
    if (!connectionFact.oauthAvailable) {
      throw new Error(`provider_oauth_unavailable:${providerId}:${connectionFact.oauthNote}`);
    }
    if (providerId === "google-identity") {
      throw new Error(`not_an_ai_provider:${providerId}`);
    }
    if (!connectionFact.multipleAccounts) {
      throw new Error(`multi_account_unsupported:${providerId}`);
    }
    if (this.registrations.some((r) => r.providerId === providerId && r.secretStoreKey === input.secretStoreKey)) {
      throw new Error(`account_already_registered:${providerId}:${input.accountIdentifier}`);
    }
    const index = this.registrations.filter((r) => r.providerId === providerId).length + 1;
    const accountResourceId = `acct_${providerId}_extra_${index}`;
    const registration: AccountRegistration = {
      providerId,
      accountResourceId,
      accountIdentifier: input.accountIdentifier,
      authenticationMethod: "oauth",
      envName: null,
      enabled: true,
      registeredAt: input.registeredAt ?? new Date().toISOString(),
      lastVerified: null,
      credentialKind: "secret_store",
      secretStoreKey: input.secretStoreKey,
    };
    this.registrations.push(registration);
    await this.save();
    return { ...registration };
  }

  async unregister(accountResourceId: string): Promise<void> {
    await this.ensureLoaded();
    const before = this.registrations.length;
    this.registrations = this.registrations.filter((entry) => entry.accountResourceId !== accountResourceId);
    if (this.registrations.length === before) {
      throw new Error(`account_not_found:${accountResourceId}`);
    }
    await this.save();
  }

  async setEnabled(accountResourceId: string, enabled: boolean): Promise<void> {
    await this.ensureLoaded();
    const entry = this.registrations.find((item) => item.accountResourceId === accountResourceId);
    if (!entry) throw new Error(`account_not_found:${accountResourceId}`);
    entry.enabled = enabled;
    await this.save();
  }

  /** Presence re-check (masked). Never touches values. */
  async verifyAll(now = new Date()): Promise<void> {
    await this.ensureLoaded();
    for (const entry of this.registrations) {
      if (entry.envName) {
        void this.resolverPresence(entry.envName);
      }
      entry.lastVerified = now.toISOString();
    }
    await this.save();
  }

  /** Full status view for one provider: default account + registered extras. */
  viewsForProvider(providerId: string, account: AccountResource, quota: ManagedAccountView["quota"] | null): ManagedAccountView[] {
    const views: ManagedAccountView[] = [];
    const fact = OFFICIAL_AUTH_FACTS[providerId];
    views.push(this.viewFor(account, fact, quota, null));
    for (const registration of this.registrations) {
      if (registration.providerId !== providerId) continue;
      const extraAccount: AccountResource = {
        accountResourceId: registration.accountResourceId,
        providerId: registration.providerId,
        accountIdentifier: registration.accountIdentifier,
        authenticationMethod: registration.authenticationMethod,
        policyStatus: account.policyStatus,
        enabled: registration.enabled,
        availableModels: [...account.availableModels],
        quota: null,
        lastPolicyVerification: account.lastPolicyVerification,
      };
      views.push({
        ...this.viewFor(extraAccount, fact, null, registration.lastVerified, registration.envName, registration.secretStoreKey ?? null),
        registeredAt: registration.registeredAt,
      });
    }
    return views;
  }

  private viewFor(account: AccountResource, fact: OfficialAuthFact | undefined, quota: ManagedAccountView["quota"], lastVerified: string | null, envNameOverride: string | null = null, secretStoreKeyOverride: string | null = null): ManagedAccountView {
    const oauthBacked = secretStoreKeyOverride !== null || account.authenticationMethod === "oauth";
    const envName = !oauthBacked
      ? envNameOverride ?? fact?.envName ?? (account.authenticationMethod === "api_key" ? PROVIDER_ENV_MAP[account.providerId.toLowerCase()] ?? null : null)
      : null;
    const credentialPresent = oauthBacked
      ? (secretStoreKeyOverride ? this.secretPresence(secretStoreKeyOverride) : false)
      : envName
        ? this.resolverPresence(envName)
        : account.authenticationMethod === "local";
    return {
      providerId: account.providerId,
      accountResourceId: account.accountResourceId,
      accountIdentifier: account.accountIdentifier,
      authenticationMethod: account.authenticationMethod,
      authKind: oauthBacked ? "oauth" : (fact?.kind ?? (account.authenticationMethod === "mock" ? "mock" : "unsupported")),
      envName,
      credentialPresent,
      enabled: account.enabled,
      pricingTier: pricingTierFor(account.availableModels[0] ?? "", providerKindFor(account.providerId), account.providerId),
      official: fact?.official ?? false,
      multipleAccounts: fact?.multipleAccounts ?? false,
      health: account.enabled ? (oauthBacked ? (credentialPresent ? "available" : "unavailable") : envName ? (credentialPresent ? "available" : "unavailable") : "unknown") : "unavailable",
      quota,
      lastVerified: lastVerified ?? account.lastPolicyVerification,
      registeredAt: null,
      note: fact?.note ?? "لا توجد آلية مصادقة رسمية مسجلة.",
    };
  }

  /** Router gate (G): an account must not become a usable route when it is
   *  disabled or lacks valid credentials. Mock/local accounts are exempt
   *  (local fallback), matching the local-first model. Default systems do
   *  not wire the gate — behavior is unchanged unless explicitly enabled. */
  routerGate(): (account: AccountResource) => boolean {
    return (account: AccountResource): boolean => {
      if (!account.enabled) return false;
      if (account.authenticationMethod === "mock") return true;
      if (account.authenticationMethod === "local") return true;
      const registration = this.registrations.find((r) => r.accountResourceId === account.accountResourceId);
      if (registration && !registration.enabled) return false;
      if (registration?.secretStoreKey) {
        return this.secretPresence(registration.secretStoreKey);
      }
      const envName = registration?.envName ?? PROVIDER_ENV_MAP[account.providerId.toLowerCase()];
      if (!envName) return true;
      return this.resolverPresence(envName);
    };
  }

  /** Persisted enabled state applied to the in-memory AccountRegistry. */
  applyEnabled(accountRegistry: { get(id: string): { enabled: boolean } | undefined; enable(id: string): void; disable(id: string): void }): void {
    for (const registration of this.registrations) {
      const existing = accountRegistry.get(registration.accountResourceId);
      if (!existing) continue;
      if (registration.enabled) accountRegistry.enable(registration.accountResourceId);
      else accountRegistry.disable(registration.accountResourceId);
    }
  }

  /** Build the AccountResource+CredentialRef for a registered extra account
   *  so a system can register it into its registry. */
  resourceFor(registration: AccountRegistration, base: AccountResource): { account: AccountResource; credential: CredentialRef | null } {
    const account: AccountResource = {
      accountResourceId: registration.accountResourceId,
      providerId: registration.providerId,
      accountIdentifier: registration.accountIdentifier,
      authenticationMethod: registration.authenticationMethod,
      policyStatus: base.policyStatus,
      enabled: registration.enabled,
      availableModels: [...base.availableModels],
      quota: null,
      lastPolicyVerification: null,
    };
    const credential: CredentialRef | null = registration.envName
      ? {
          credentialRefId: `cred_${registration.accountResourceId}`,
          providerId: registration.providerId,
          accountResourceId: registration.accountResourceId,
          secretBackend: "environment",
          secretName: registration.envName,
          scopeSummary: `Environment credential ${registration.envName} (presence-only management).`,
          createdAt: registration.registeredAt,
          rotatedAt: null,
          enabled: registration.enabled,
        }
      : null;
    return { account, credential };
  }

  private resolverPresence(envName: string): boolean {
    const value = process.env[envName];
    return Boolean(value && value.trim().length > 0);
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) await this.load();
  }

  private accountsPath(): string {
    return join(this.root, WORKSPACE_META_DIR, ACCOUNTS_FILE);
  }
}

function providerKindFor(providerId: string): string {
  const kind = providerId.toLowerCase().replace(/^mock-/, "");
  if (kind === "huggingface") return "future";
  return kind === "gemini" ? "google_gemini" : kind;
}