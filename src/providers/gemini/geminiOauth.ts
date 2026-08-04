import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { WORKSPACE_META_DIR } from "./../../core/manifest.ts";
import { DpapiSecretStore, MemorySecretStore } from "./../../core/credentialStore.ts";
import type { SecretStore } from "./../../core/credentialStore.ts";
import {
  OAuthConfigError,
  OAuthFlowError,
  createPkcePair,
  createLoopbackCallback,
  defaultFetch,
  defaultOpenBrowser,
  exchangeAuthorizationCode,
  refreshTokenRequest,
  revokeTokenRequest,
} from "./../../core/oauth.ts";
import type { LoopbackCallback, OAuthFetchLike } from "./../../core/oauth.ts";
import { GOOGLE_OAUTH_CLIENT_ID_ENV, GOOGLE_OAUTH_CLIENT_SECRET_ENV } from "./../../core/identity.ts";

/**
 * Phase 17 — official Gemini API OAuth (user credentials instead of API key).
 *
 * Officially documented at https://ai.google.dev/gemini-api/docs/oauth :
 * the Generative Language API accepts a Google OAuth 2.0 access token for
 * the scope `https://www.googleapis.com/auth/generative-language` (REST
 * reference: generateContent requires that scope). Setup requires a Google
 * Cloud project with the Generative Language API enabled and an OAuth
 * consent screen; the loopback client flow (RFC 8252) is used.
 *
 * Honest limits (documented, never faked):
 *  - access token: memory only;
 *  - refresh token: persisted ONLY via SecretStore (Windows DPAPI). Without
 *    a secure store the connection is session-only and reported as such;
 *  - the file-upload endpoint still requires an API key (official docs +
 *    Google AI forum #77699); this is reported, not worked around;
 *  - free-tier classification stays tied to AI-Studio API-key usage; OAuth
 *    quota follows the Cloud project and is reported UNKNOWN.
 *
 * Client ID configuration: GEMINI_OAUTH_CLIENT_ID (fallback
 * GOOGLE_OAUTH_CLIENT_ID) + optional GEMINI_OAUTH_CLIENT_SECRET. The client
 * must belong to a project where the Generative Language API is enabled.
 */

export const GEMINI_OAUTH_CLIENT_ID_ENV = "GEMINI_OAUTH_CLIENT_ID";
export const GEMINI_OAUTH_CLIENT_SECRET_ENV = "GEMINI_OAUTH_CLIENT_SECRET";
export const GEMINI_OAUTH_SCOPE = "https://www.googleapis.com/auth/generative-language";
export const GEMINI_OAUTH_ID_SCOPES = ["openid", "email", GEMINI_OAUTH_SCOPE] as const;
export const GEMINI_OAUTH_TIMEOUT_MS = 120_000;
export const GEMINI_OAUTH_REFRESH_KEY_PREFIX = "gemini:oauth:refresh:";
export const GEMINI_REST_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta";

export interface GeminiOAuthStatus {
  configured: boolean;
  missingConfig: string[];
  connected: boolean;
  refreshStorage: SecretStore["backend"] | "none";
}

export interface GeminiOAuthDeps {
  secretStore?: SecretStore;
  fetchImpl?: OAuthFetchLike;
  openBrowser?: (url: string) => void;
  loopback?: (expectedState: string | null, timeoutMs: number, options?: { requireState?: boolean }) => Promise<LoopbackCallback>;
  now?: () => Date;
}

interface GeminiSessionTokens {
  accessToken: string;
  expiresAt: number;
}

export class GeminiOAuthClient {
  private session: GeminiSessionTokens | null = null;
  private readonly root: string;
  private readonly secretStore: SecretStore;
  private readonly fetchImpl: OAuthFetchLike;
  private readonly openBrowser: (url: string) => void;
  private readonly loopback: GeminiOAuthDeps["loopback"];
  private readonly now: () => Date;
  /** The account-specific refresh-key name (scope: one Google account). */
  private readonly refreshKeyName: string;

  constructor(root: string, refreshKeyName: string, deps: GeminiOAuthDeps = {}) {
    this.root = root;
    this.refreshKeyName = refreshKeyName;
    this.secretStore = deps.secretStore ?? new DpapiSecretStore(root);
    this.fetchImpl = deps.fetchImpl ?? defaultFetch;
    this.openBrowser = deps.openBrowser ?? defaultOpenBrowser;
    this.loopback = deps.loopback ?? ((state, timeoutMs, options) => createLoopbackCallback(state, timeoutMs, options));
    this.now = deps.now ?? (() => new Date());
  }

  get storage(): SecretStore["backend"] | "none" {
    return this.secretStore.available ? this.secretStore.backend : "none";
  }

  /** Resolved OAuth client configuration (dedicated env first, Google
   *  identity env as documented fallback — same Google OAuth surface). */
  configStatus(): { configured: boolean; missing: string[] } {
    const missing: string[] = [];
    const clientId = process.env[GEMINI_OAUTH_CLIENT_ID_ENV]?.trim() || process.env[GOOGLE_OAUTH_CLIENT_ID_ENV]?.trim();
    if (!clientId) missing.push(`${GEMINI_OAUTH_CLIENT_ID_ENV} (أو ${GOOGLE_OAUTH_CLIENT_ID_ENV})`);
    return { configured: missing.length === 0, missing };
  }

  private oauthClientConfig(): { clientId: string; clientSecret: string | null } {
    const clientId = process.env[GEMINI_OAUTH_CLIENT_ID_ENV]?.trim() || process.env[GOOGLE_OAUTH_CLIENT_ID_ENV]?.trim();
    const clientSecret =
      process.env[GEMINI_OAUTH_CLIENT_SECRET_ENV]?.trim() ||
      process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV]?.trim() ||
      null;
    if (!clientId) throw new OAuthConfigError("not_configured", [`${GEMINI_OAUTH_CLIENT_ID_ENV} (أو ${GOOGLE_OAUTH_CLIENT_ID_ENV})`]);
    return { clientId, clientSecret };
  }

  /** Full official OAuth connect: browser → loopback callback → token
   *  exchange → userinfo → refresh token persisted via SecretStore. */
  async connect(): Promise<{ googleSub: string; accountIdentifier: string }> {
    const { clientId, clientSecret } = this.oauthClientConfig();
    const { verifier, challenge } = createPkcePair();
    const state = randomBytes(16).toString("base64url");
    const callback = await this.loopback(state, GEMINI_OAUTH_TIMEOUT_MS);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callback.redirectUri,
      response_type: "code",
      scope: GEMINI_OAUTH_ID_SCOPES.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
    });
    if (clientSecret) params.set("client_secret", clientSecret);
    this.openBrowser(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
    const { code } = await callback.wait();
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: callback.redirectUri,
      code_verifier: verifier,
    });
    if (clientSecret) body.set("client_secret", clientSecret);
    const tokens = await exchangeAuthorizationCode(this.fetchImpl, "https://oauth2.googleapis.com/token", body);
    const profile = await this.fetchUserinfo(tokens.accessToken);
    this.session = { accessToken: tokens.accessToken, expiresAt: this.now().getTime() + tokens.expiresInSeconds * 1000 };
    if (tokens.refreshToken) {
      const storageReady = typeof this.secretStore.probe === "function"
        ? await this.secretStore.probe()
        : this.secretStore.available;
      if (storageReady) {
        await mkdir(join(this.root, WORKSPACE_META_DIR), { recursive: true });
        await this.secretStore.set(this.refreshKeyName, tokens.refreshToken);
      }
    }
    return { googleSub: profile.sub, accountIdentifier: profile.email ?? profile.sub };
  }

  /** Access token with automatic refresh. Returns null when the credential
   *  is missing/invalid — the caller reports the failure honestly. */
  async getAccessToken(): Promise<string | null> {
    if (this.session && this.session.expiresAt > this.now().getTime()) {
      return this.session.accessToken;
    }
    const refreshToken = await this.secretStore.get(this.refreshKeyName);
    if (!refreshToken) return null;
    const { clientId, clientSecret } = this.oauthClientConfig();
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: refreshToken,
    });
    if (clientSecret) body.set("client_secret", clientSecret);
    const tokens = await refreshTokenRequest(this.fetchImpl, "https://oauth2.googleapis.com/token", body);
    if (!tokens) return null;
    this.session = { accessToken: tokens.accessToken, expiresAt: this.now().getTime() + tokens.expiresInSeconds * 1000 };
    return tokens.accessToken;
  }

  async hasRefreshToken(): Promise<boolean> {
    return (await this.secretStore.get(this.refreshKeyName)) !== null;
  }

  async revoke(): Promise<void> {
    const refreshToken = await this.secretStore.get(this.refreshKeyName);
    if (refreshToken) {
      await revokeTokenRequest(this.fetchImpl, "https://oauth2.googleapis.com/revoke", refreshToken);
    }
    await this.secretStore.delete(this.refreshKeyName);
    this.session = null;
  }

  async status(): Promise<GeminiOAuthStatus> {
    const status = this.configStatus();
    const connected = this.session !== null || (await this.hasRefreshToken());
    return { configured: status.configured, missingConfig: status.missing, connected, refreshStorage: this.storage };
  }

  private async fetchUserinfo(accessToken: string): Promise<{ sub: string; email: string | null }> {
    const response = await this.fetchImpl("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const payload = await response.json();
    if (!response.ok || typeof payload.sub !== "string") {
      throw new OAuthFlowError(response.ok ? "malformed_userinfo" : `userinfo_${response.status}`);
    }
    return {
      sub: payload.sub as string,
      email: typeof payload.email === "string" ? payload.email : null,
    };
  }
}

/** New MemorySecretStore convenience for tests: persistent in-process store. */
export function createMemorySecretStore(): MemorySecretStore {
  return new MemorySecretStore();
}
