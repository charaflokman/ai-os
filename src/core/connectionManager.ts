import { DpapiSecretStore } from "./credentialStore.ts";
import type { SecretStore } from "./credentialStore.ts";
import { AiAccountManager } from "./accountManager.ts";
import type { AccountRegistration, ManagedAccountView } from "./accountManager.ts";
import { CONNECTION_FACTS, connectionFactFor } from "./providerDiscovery.ts";
import type { ProviderConnectionFact } from "./providerDiscovery.ts";
import { GeminiOAuthClient, GEMINI_OAUTH_REFRESH_KEY_PREFIX } from "../providers/gemini/geminiOauth.ts";
import { OpenRouterOAuthClient, OPENROUTER_OAUTH_KEY_PREFIX } from "../providers/openrouter/openrouterOauth.ts";
import { LocalOllamaProvider } from "../providers/local/ollamaProvider.ts";
import type { AccountResource } from "./types.ts";
import { defaultFetch, defaultOpenBrowser } from "./oauth.ts";
import type { LoopbackCallback, OAuthFetchLike } from "./oauth.ts";

/**
 * Phase 17 — unified AI Account Connection manager.
 *
 * One abstraction over every authentication mechanism:
 *   - OAuth (official): Gemini via Google OAuth, OpenRouter via OpenRouter
 *     PKCE (yields a user-controlled API key);
 *   - API key (official fallback): OpenAI / Anthropic / Gemini / OpenRouter;
 *   - local: Ollama daemon.
 *
 * Lifecycle implemented here: connect → verify → use (routing) →
 * disable/enable → disconnect. Views expose reasons the user can act on
 * (NOT_CONNECTED / NO_CREDENTIAL / OAUTH_REQUIRED / UNAVAILABLE / OFFLINE /
 * DISABLED / QUOTA_EXHAUSTED / FAILED) — never a secret value.
 *
 * Security contract: only SecretStore key NAMES enter accounts.json; values
 * live in the SecretStore (Windows DPAPI) or the environment. The presence
 * cache holds booleans only. Disabled or unauthenticated accounts never
 * issue a network request (router gate).
 */

export type ConnectionState =
  | "CONNECTED"
  | "NOT_CONNECTED"
  | "NO_CREDENTIAL"
  | "OAUTH_REQUIRED"
  | "UNAVAILABLE"
  | "OFFLINE"
  | "DISABLED"
  | "QUOTA_EXHAUSTED"
  | "FAILED"
  | "UNKNOWN";

export const CONNECTION_STATE_LABELS: Record<ConnectionState, string> = {
  CONNECTED: "متصل",
  NOT_CONNECTED: "غير متصل",
  NO_CREDENTIAL: "لا توجد بيانات اعتماد",
  OAUTH_REQUIRED: "يتطلب OAuth رسميًا",
  UNAVAILABLE: "غير متاح",
  OFFLINE: "غير متصل (محلي)",
  DISABLED: "معطّل",
  QUOTA_EXHAUSTED: "الحصة مستنفدة",
  FAILED: "فشل المصادقة",
  UNKNOWN: "غير معروف",
};

export interface ConnectionView {
  providerId: string;
  accountResourceId: string;
  accountIdentifier: string;
  authMethod: string;
  status: ConnectionState;
  statusReason: string;
  models: string[];
  quota: ManagedAccountView["quota"];
  enabled: boolean;
  connectedAt: string | null;
  multipleAccounts: boolean;
  oauthAvailable: boolean;
  pricingTier: string;
}

export interface ConnectResult {
  providerId: string;
  accountResourceId: string;
  accountIdentifier: string;
  authMethod: string;
  storage: SecretStore["backend"] | "none";
  note: string;
}

export interface ConnectionManagerDeps {
  secretStore?: SecretStore;
  fetchImpl?: OAuthFetchLike;
  openBrowser?: (url: string) => void;
  loopback?: (expectedState: string | null, timeoutMs: number, options?: { requireState?: boolean }) => Promise<LoopbackCallback>;
  now?: () => Date;
  ollama?: LocalOllamaProvider;
}

/** OAuth clients keyed by account resource id, restored across restarts. */
interface OAuthHandle {
  kind: "gemini" | "openrouter";
  client: GeminiOAuthClient | OpenRouterOAuthClient;
  secretStoreKey: string;
}

export class AiConnectionManager {
  readonly manager: AiAccountManager;
  private readonly root: string;
  private readonly secretStore: SecretStore;
  private readonly deps: ConnectionManagerDeps;
  private readonly oauthHandles = new Map<string, OAuthHandle>();
  /** Boolean-only presence cache for SecretStore-backed credentials. */
  private readonly presenceCache = new Map<string, boolean>();
  private readonly ollama: LocalOllamaProvider;

  constructor(root: string, manager: AiAccountManager, deps: ConnectionManagerDeps = {}) {
    this.root = root;
    this.manager = manager;
    this.deps = deps;
    this.secretStore = deps.secretStore ?? new DpapiSecretStore(root);
    this.ollama = deps.ollama ?? new LocalOllamaProvider("local", {
      accountResourceId: "acct_local",
      providerId: "local",
      accountIdentifier: "local-ollama",
      authenticationMethod: "local",
      policyStatus: "UNKNOWN",
      enabled: true,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    }, []);
    manager.bindSecretPresence((key) => this.presenceCache.get(key) ?? false);
  }

  /** Load persisted registrations + refresh OAuth presence (restart/reload). */
  async load(): Promise<void> {
    const registrations = await this.manager.load();
    for (const registration of registrations) {
      if (registration.credentialKind === "secret_store" && registration.secretStoreKey) {
        this.restoreOAuthHandle(registration);
        this.presenceCache.set(registration.secretStoreKey, (await this.secretStore.get(registration.secretStoreKey)) !== null);
      }
    }
  }

  get oauthAvailableProviders(): string[] {
    return Object.entries(CONNECTION_FACTS)
      .filter(([, fact]) => fact.oauthAvailable && fact.providerId !== "google-identity")
      .map(([id]) => id);
  }

  /** Official connect for a provider (OAuth where officially available,
   *  local detection for Ollama; API-key providers report why OAuth is not
   *  available instead of pretending). */
  async connect(providerId: string): Promise<ConnectResult> {
    const fact = connectionFactFor(providerId);
    if (!fact) throw new Error(`unsupported_provider:${providerId}`);
    if (providerId === "google-identity") throw new Error(`not_an_ai_provider:${providerId}`);
    if (providerId === "local") return this.connectLocal();
    if (!fact.oauthAvailable) {
      throw new Error(`provider_oauth_unavailable:${providerId}:${fact.oauthNote}`);
    }
    if (providerId === "gemini") return this.connectGemini(fact);
    if (providerId === "openrouter") return this.connectOpenRouter(fact);
    throw new Error(`provider_oauth_unimplemented:${providerId}:${fact.oauthNote}`);
  }

  private async connectLocal(): Promise<ConnectResult> {
    // Real probe: local connection is verified against the running daemon.
    const health = await Promise.resolve(this.ollama.healthCheck(true));
    const reachable = health.status !== "UNAVAILABLE";
    return {
      providerId: "local",
      accountResourceId: "acct_local",
      accountIdentifier: "local-ollama",
      authMethod: "local",
      storage: "none",
      note: reachable
        ? "الاتصال المحلي متاح (خادم Ollama يعمل)."
        : "خادم Ollama المحلي غير متاح الآن (OFFLINE) — لا حاجة لأي مفتاح؛ شغّل ollama serve ثم أعد المحاولة.",
    };
  }

  private async connectGemini(fact: ProviderConnectionFact): Promise<ConnectResult> {
    const refreshKeyName = `${GEMINI_OAUTH_REFRESH_KEY_PREFIX}${uniqueSuffix()}`;
    const client = new GeminiOAuthClient(this.root, refreshKeyName, this.oauthDeps());
    const profile = await client.connect();
    const registration = await this.manager.registerOauth({
      providerId: "gemini",
      accountIdentifier: profile.accountIdentifier,
      secretStoreKey: refreshKeyName,
    });
    this.oauthHandles.set(registration.accountResourceId, { kind: "gemini", client, secretStoreKey: refreshKeyName });
    this.presenceCache.set(refreshKeyName, true);
    return {
      providerId: "gemini",
      accountResourceId: registration.accountResourceId,
      accountIdentifier: registration.accountIdentifier,
      authMethod: "oauth",
      storage: client.storage,
      note: fact.oauthNote,
    };
  }

  private async connectOpenRouter(fact: ProviderConnectionFact): Promise<ConnectResult> {
    const keyName = `${OPENROUTER_OAUTH_KEY_PREFIX}${uniqueSuffix()}`;
    const client = new OpenRouterOAuthClient(this.root, keyName, this.oauthDeps());
    const profile = await client.connect();
    const registration = await this.manager.registerOauth({
      providerId: "openrouter",
      accountIdentifier: profile.accountIdentifier,
      secretStoreKey: keyName,
    });
    this.oauthHandles.set(registration.accountResourceId, { kind: "openrouter", client, secretStoreKey: keyName });
    this.presenceCache.set(keyName, true);
    return {
      providerId: "openrouter",
      accountResourceId: registration.accountResourceId,
      accountIdentifier: registration.accountIdentifier,
      authMethod: "oauth",
      storage: client.storage,
      note: `${fact.oauthNote} الفوترة على حساب المستخدم (آلية رسمية).`,
    };
  }

  /** Honest verification: refresh/success → CONNECTED; failure → FAILED.
   *  Local providers are probed against the running daemon (real request). */
  async verify(providerId: string, accountResourceId?: string): Promise<ConnectionView[]> {
    const views = await this.status(providerId, accountResourceId, true);
    for (const view of views) {
      const registration = this.manager.listRegistrations().find((r) => r.accountResourceId === view.accountResourceId);
      if (!registration || registration.credentialKind !== "secret_store") continue;
      const ok = await this.verifyOAuthRegistration(registration);
      if (ok) {
        if (registration.secretStoreKey) this.presenceCache.set(registration.secretStoreKey, true);
      } else {
        if (registration.secretStoreKey) this.presenceCache.set(registration.secretStoreKey, false);
      }
    }
    return this.status(providerId, accountResourceId, true);
  }

  private async verifyOAuthRegistration(registration: AccountRegistration): Promise<boolean> {
    const handle = this.oauthHandles.get(registration.accountResourceId);
    if (handle?.kind === "gemini") {
      const token = await (handle.client as GeminiOAuthClient).getAccessToken();
      return token !== null;
    }
    if (handle?.kind === "openrouter") {
      const key = await (handle.client as OpenRouterOAuthClient).getKey();
      return key !== null;
    }
    return (await this.secretStore.get(registration.secretStoreKey ?? "")) !== null;
  }

  /** Disconnect: revoke (where officially supported) + delete secret +
   *  unregister. Never leaves a usable account behind. */
  async disconnect(accountResourceId: string): Promise<{ providerId: string; revoked: boolean }> {
    const registration = this.manager.listRegistrations().find((r) => r.accountResourceId === accountResourceId);
    if (!registration) throw new Error(`account_not_found:${accountResourceId}`);
    const handle = this.oauthHandles.get(accountResourceId);
    let revoked = false;
    if (handle?.kind === "gemini") {
      await (handle.client as GeminiOAuthClient).revoke();
      revoked = true;
    } else if (handle?.kind === "openrouter") {
      await (handle.client as OpenRouterOAuthClient).disconnect();
      revoked = false; // OpenRouter: no official revoke endpoint (documented).
    } else if (registration.secretStoreKey) {
      await this.secretStore.delete(registration.secretStoreKey);
    }
    if (registration.secretStoreKey) this.presenceCache.delete(registration.secretStoreKey);
    this.oauthHandles.delete(accountResourceId);
    await this.manager.unregister(accountResourceId);
    return { providerId: registration.providerId, revoked };
  }

  /** Unified accounts view (section 8). No secret values anywhere. */
  async status(providerId?: string, accountResourceId?: string, probeLocal = false): Promise<ConnectionView[]> {
    const baseAccounts = this.baseAccountViews();
    const views: ConnectionView[] = [];
    for (const [id, fact] of Object.entries(CONNECTION_FACTS)) {
      if (id === "google-identity") continue;
      if (providerId && id !== providerId) continue;
      const registrationViews = this.manager.viewsForProvider(id, baseAccounts[id] ?? this.placeholderAccount(id), null);
      const models = (baseAccounts[id] ?? this.placeholderAccount(id)).availableModels ?? [];
      for (const view of registrationViews) {
        if (accountResourceId && view.accountResourceId !== accountResourceId) continue;
        views.push(await this.toConnectionView(view, fact, models, probeLocal));
      }
    }
    return views;
  }

  /** The usable account for a provider (gate + credential presence), or null. */
  async selectAccount(providerId: string): Promise<{ accountResourceId: string } | null> {
    const views = await this.status(providerId);
    const usable = views.filter((v) => v.status === "CONNECTED" && v.enabled);
    if (usable.length === 0) return null;
    return { accountResourceId: usable[0].accountResourceId };
  }

  /** Token/key provider for an OAuth-backed registration (system wiring).
   *  Returns null for env/local accounts or unknown ids. Never exposes a
   *  value — only a lazy accessor the provider calls at request time. */
  async tokenProviderFor(accountResourceId: string): Promise<(() => Promise<string | null>) | null> {
    const registration = this.manager.listRegistrations().find((r) => r.accountResourceId === accountResourceId);
    if (!registration || registration.credentialKind !== "secret_store" || !registration.secretStoreKey) return null;
    if (!this.oauthHandles.has(accountResourceId)) this.restoreOAuthHandle(registration);
    const handle = this.oauthHandles.get(accountResourceId);
    if (handle?.kind === "gemini") {
      const client = handle.client as GeminiOAuthClient;
      return () => client.getAccessToken();
    }
    if (handle?.kind === "openrouter") {
      const client = handle.client as OpenRouterOAuthClient;
      return () => client.getKey();
    }
    return null;
  }

  /** Router gate with OAuth-aware presence (env OR secret-store cache). */
  routerGate(): (account: AccountResource) => boolean {
    return this.manager.routerGate();
  }

  private async toConnectionView(view: ManagedAccountView, fact: ProviderConnectionFact, models: string[], probeLocal = false): Promise<ConnectionView> {
    let status: ConnectionState;
    let reason: string;
    if (!view.enabled) {
      status = "DISABLED";
      reason = "الحساب معطّل يدويًا — لن يصدر أي طلب شبكة.";
    } else if (view.authenticationMethod === "local") {
      const health = await Promise.resolve(this.ollama.healthCheck(probeLocal));
      status = health.status === "UNAVAILABLE" ? "OFFLINE" : "CONNECTED";
      reason = health.status === "UNAVAILABLE"
        ? "خادم Ollama المحلي غير متصل (لا مفتاح مطلوب) — شغّل ollama serve ثم أعد الفحص."
        : probeLocal
          ? "الاتصال المحلي مؤكد (فحص مباشر للخادم)."
          : "الاتصال المحلي متاح (لا مفاتيح) — الفحص المباشر عبر accounts verify.";
    } else if (view.authenticationMethod === "oauth") {
      const registration = this.manager.listRegistrations().find((r) => r.accountResourceId === view.accountResourceId);
      const present = registration?.secretStoreKey ? this.presenceCache.get(registration.secretStoreKey) ?? false : false;
      if (present) {
        status = "CONNECTED";
        reason = "OAuth رسمي — توكن/مفتاح مخزن بأمان (DPAPI) وقابل للتجديد.";
      } else {
        status = "FAILED";
        reason = "OAuth متصل سابقًا لكن بيانات الاعتماد المخزنة مفقودة/منتهية — أعد الاتصال.";
      }
    } else if (view.credentialPresent) {
      status = "CONNECTED";
      reason = fact.oauthAvailable
        ? "مفتاح API موجود (بديل OAuth متاح رسميًا)."
        : "مفتاح API رسمي موجود.";
    } else {
      status = fact.oauthAvailable ? "OAUTH_REQUIRED" : "NO_CREDENTIAL";
      reason = fact.oauthAvailable
        ? `لا يوجد مفتاح ولا OAuth مفعّل — استخدم: accounts connect ${view.providerId} (${fact.oauthNote})`
        : `لا يوجد مفتاح API رسمي — استخدم: accounts register ${view.providerId} <ENV_NAME>`;
    }
    return {
      providerId: view.providerId,
      accountResourceId: view.accountResourceId,
      accountIdentifier: view.accountIdentifier,
      authMethod: view.authenticationMethod,
      status,
      statusReason: reason,
      models,
      quota: view.quota,
      enabled: view.enabled,
      connectedAt: view.registeredAt,
      multipleAccounts: fact.multipleAccounts,
      oauthAvailable: fact.oauthAvailable,
      pricingTier: view.pricingTier,
    };
  }

  private baseAccountViews(): Record<string, AccountResource> {
    const result: Record<string, AccountResource> = {};
    for (const [id, fact] of Object.entries(CONNECTION_FACTS)) {
      if (id === "google-identity") continue;
      result[id] = {
        accountResourceId: `acct_${id}`,
        providerId: id,
        accountIdentifier: `${id}-base`,
        authenticationMethod: fact.local ? "local" : fact.oauthAvailable ? "api_key" : "api_key",
        policyStatus: "UNKNOWN",
        enabled: true,
        availableModels: [],
        quota: null,
        lastPolicyVerification: null,
      };
    }
    return result;
  }

  private placeholderAccount(providerId: string): AccountResource {
    const fact = connectionFactFor(providerId);
    return {
      accountResourceId: `acct_${providerId}`,
      providerId,
      accountIdentifier: `${providerId}-base`,
      authenticationMethod: fact?.local ? "local" : "api_key",
      policyStatus: "UNKNOWN",
      enabled: true,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    };
  }

  private restoreOAuthHandle(registration: AccountRegistration): void {
    if (registration.providerId === "gemini" && registration.secretStoreKey) {
      const client = new GeminiOAuthClient(this.root, registration.secretStoreKey, this.oauthDeps());
      this.oauthHandles.set(registration.accountResourceId, { kind: "gemini", client, secretStoreKey: registration.secretStoreKey });
    } else if (registration.providerId === "openrouter" && registration.secretStoreKey) {
      const client = new OpenRouterOAuthClient(this.root, registration.secretStoreKey, this.oauthDeps());
      this.oauthHandles.set(registration.accountResourceId, { kind: "openrouter", client, secretStoreKey: registration.secretStoreKey });
    }
  }

  private oauthDeps(): { secretStore: SecretStore; fetchImpl: OAuthFetchLike; openBrowser?: (url: string) => void; loopback?: (s: string | null, t: number, o?: { requireState?: boolean }) => Promise<LoopbackCallback>; now?: () => Date } {
    return {
      secretStore: this.secretStore,
      fetchImpl: this.deps.fetchImpl ?? defaultFetch,
      openBrowser: this.deps.openBrowser ?? defaultOpenBrowser,
      loopback: this.deps.loopback,
      now: this.deps.now,
    };
  }
}

function uniqueSuffix(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
