import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { WORKSPACE_META_DIR } from "./../../core/manifest.ts";
import { DpapiSecretStore, MemorySecretStore } from "./../../core/credentialStore.ts";
import type { SecretStore } from "./../../core/credentialStore.ts";
import {
  OAuthFlowError,
  createPkcePair,
  createLoopbackCallback,
  defaultFetch,
  defaultOpenBrowser,
} from "./../../core/oauth.ts";
import type { LoopbackCallback, OAuthFetchLike } from "./../../core/oauth.ts";

/**
 * Phase 17 — official OpenRouter OAuth (PKCE).
 *
 * Documented at https://openrouter.ai/docs/guides/overview/auth/oauth :
 * the user authorizes in the browser, is redirected back with a `code`, and
 * the app exchanges it at POST https://openrouter.ai/api/v1/auth/keys for a
 * **user-controlled API key** (shown once). Localhost callbacks on any port
 * are officially supported; no client ID is required.
 *
 * Honest model:
 *  - the result is an API key — the provider's official auth is "OAuth that
 *    yields a per-user key"; usage still bills the user's OpenRouter
 *    account. This is the official mechanism, not an API-key bypass;
 *  - the key is persisted ONLY via SecretStore (Windows DPAPI). Without a
 *    secure store the connection is session-only and reported as such;
 *  - OpenRouter documents no revoke endpoint for these keys: disconnect
 *    deletes the local secret and tells the user to revoke at
 *    openrouter.ai/keys (limitation, not a fake "revoked" claim).
 *
 * State handling: the official docs do not document a `state` echo, so PKCE
 * is the primary protection (OAuth 2.1); `state` is embedded in the
 * callback URL and validated when the provider echoes it back.
 */

export const OPENROUTER_AUTH_ENDPOINT = "https://openrouter.ai/auth";
export const OPENROUTER_KEYS_ENDPOINT = "https://openrouter.ai/api/v1/auth/keys";
export const OPENROUTER_OAUTH_KEY_PREFIX = "openrouter:oauth:key:";
export const OPENROUTER_OAUTH_TIMEOUT_MS = 120_000;

export interface OpenRouterOAuthStatus {
  connected: boolean;
  refreshStorage: SecretStore["backend"] | "none";
  revokeSupported: false;
}

export interface OpenRouterOAuthDeps {
  secretStore?: SecretStore;
  fetchImpl?: OAuthFetchLike;
  openBrowser?: (url: string) => void;
  loopback?: (expectedState: string | null, timeoutMs: number, options?: { requireState?: boolean }) => Promise<LoopbackCallback>;
}

interface OpenRouterKeyExchange {
  key: string;
  user?: Record<string, unknown>;
}

export class OpenRouterOAuthClient {
  private readonly root: string;
  private readonly secretStore: SecretStore;
  private readonly fetchImpl: OAuthFetchLike;
  private readonly openBrowser: (url: string) => void;
  private readonly loopback: OpenRouterOAuthDeps["loopback"];
  /** The account-specific secret-key name (one per connected OpenRouter user). */
  private readonly keyName: string;

  constructor(root: string, keyName: string, deps: OpenRouterOAuthDeps = {}) {
    this.root = root;
    this.keyName = keyName;
    this.secretStore = deps.secretStore ?? new DpapiSecretStore(root);
    this.fetchImpl = deps.fetchImpl ?? defaultFetch;
    this.openBrowser = deps.openBrowser ?? defaultOpenBrowser;
    this.loopback = deps.loopback ?? ((state, timeoutMs, options) => createLoopbackCallback(state, timeoutMs, options));
  }

  get storage(): SecretStore["backend"] | "none" {
    return this.secretStore.available ? this.secretStore.backend : "none";
  }

  /** Official connect: browser (openrouter.ai/auth) → loopback callback →
   *  code exchange → user-controlled API key persisted via SecretStore. */
  async connect(): Promise<{ accountIdentifier: string; keyId: string }> {
    const { verifier, challenge } = createPkcePair();
    const state = randomBytes(16).toString("base64url");
    const callback = await this.loopback(null, OPENROUTER_OAUTH_TIMEOUT_MS, { requireState: false });
    const callbackUrl = new URL(callback.redirectUri);
    callbackUrl.searchParams.set("state", state);
    const params = new URLSearchParams({
      callback_url: callbackUrl.toString(),
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    this.openBrowser(`${OPENROUTER_AUTH_ENDPOINT}?${params.toString()}`);
    const result = await callback.wait();
    if (result.state !== null && result.state !== state) {
      throw new OAuthFlowError("state_mismatch");
    }
    const exchange = await this.exchangeCode(result.code, verifier);
    const digest = createHash("sha256").update(exchange.key).digest("hex").slice(0, 12);
    const keyId = `or_${digest}`;
    const storageReady = typeof this.secretStore.probe === "function"
      ? await this.secretStore.probe()
      : this.secretStore.available;
    if (storageReady) {
      await mkdir(join(this.root, WORKSPACE_META_DIR), { recursive: true });
      await this.secretStore.set(this.keyName, exchange.key);
    }
    const user = exchange.user ?? {};
    const email = typeof user.email === "string" ? user.email : null;
    const name = typeof user.name === "string" ? user.name : null;
    return { accountIdentifier: email ?? name ?? keyId, keyId };
  }

  async getKey(): Promise<string | null> {
    return this.secretStore.get(this.keyName);
  }

  async status(): Promise<OpenRouterOAuthStatus> {
    return {
      connected: (await this.getKey()) !== null,
      refreshStorage: this.storage,
      revokeSupported: false,
    };
  }

  /** Local removal only. OpenRouter offers no documented revoke endpoint for
   *  these keys — the user must revoke at openrouter.ai/keys (documented). */
  async disconnect(): Promise<void> {
    await this.secretStore.delete(this.keyName);
  }

  private async exchangeCode(code: string, verifier: string): Promise<OpenRouterKeyExchange> {
    const response = await this.fetchImpl(OPENROUTER_KEYS_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
    });
    const payload = await response.json();
    if (!response.ok || typeof payload.key !== "string") {
      throw new OAuthFlowError(response.ok ? "malformed_key_response" : `key_endpoint_${response.status}`);
    }
    return {
      key: payload.key as string,
      user: typeof payload.user === "object" && payload.user !== null ? (payload.user as Record<string, unknown>) : undefined,
    };
  }
}

/** In-process store convenience for tests. */
export function createMemorySecretStore(): MemorySecretStore {
  return new MemorySecretStore();
}
