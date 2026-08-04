import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { writeJsonAtomic, readJsonStrict } from "./atomicStore.ts";
import { WORKSPACE_META_DIR } from "./manifest.ts";
import { DpapiSecretStore, MemorySecretStore } from "./credentialStore.ts";
import type { SecretStore } from "./credentialStore.ts";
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
} from "./oauth.ts";
import type { LoopbackCallback, OAuthFetchLike } from "./oauth.ts";

export { OAuthConfigError, OAuthFlowError, createPkcePair } from "./oauth.ts";
export type { LoopbackCallback } from "./oauth.ts";

/**
 * Phase 16 — Google Identity (user login to THIS application).
 *
 * Google OAuth is used ONLY to create a local user identity for the app
 * (Identity Provider = Google). It NEVER authenticates the user against any
 * AI provider: Gemini/OpenAI/Anthropic/OpenRouter/Ollama accounts use their
 * own official mechanisms (API key / local service). No Google credential is
 * ever sent to an AI provider, and no AI-provider credential is stored here.
 *
 * Flow (RFC 8252-style native/desktop): Authorization Code + PKCE with a
 * loopback redirect on 127.0.0.1. A one-shot HTTP listener receives the
 * callback; no background server is started.
 *
 * Token handling (honest):
 *  - access token: memory only, never persisted;
 *  - refresh token: persisted ONLY via SecretStore (Windows DPAPI); when no
 *    secure store is available the feature degrades to session-only and the
 *    limitation is reported — tokens are never written to plaintext JSON.
 *  - the persisted identity profile (.ai-os/identity.json) holds NON-SECRET
 *    fields only (sub, email, name, timestamps) — never tokens.
 */

export const GOOGLE_OAUTH_CLIENT_ID_ENV = "GOOGLE_OAUTH_CLIENT_ID";
export const GOOGLE_OAUTH_CLIENT_SECRET_ENV = "GOOGLE_OAUTH_CLIENT_SECRET";

export const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";
export const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
export const GOOGLE_OAUTH_SCOPES = ["openid", "email", "profile"] as const;
export const GOOGLE_OAUTH_LOGIN_TIMEOUT_MS = 120_000;
export const IDENTITY_FILE = "identity.json";
export const REFRESH_TOKEN_KEY_PREFIX = "google:refresh:";

export interface GoogleTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresInSeconds: number;
}

export interface UserIdentity {
  identityProvider: "google";
  googleSub: string;
  email: string | null;
  name: string | null;
  loggedInAt: string;
}

export type IdentitySessionState = "none" | "active" | "refreshable" | "expired";

export interface IdentityStatus {
  configured: boolean;
  missingConfig: string[];
  identity: UserIdentity | null;
  session: IdentitySessionState;
  refreshStorage: SecretStore["backend"] | "none";
}

export interface LoginResult {
  identity: UserIdentity;
  storage: SecretStore["backend"] | "none";
}

export interface GoogleIdentityDeps {
  secretStore?: SecretStore;
  fetchImpl?: OAuthFetchLike;
  openBrowser?: (url: string) => void;
  loopback?: (expectedState: string, timeoutMs: number) => Promise<LoopbackCallback>;
  now?: () => Date;
}

function defaultLoopback(expectedState: string, timeoutMs: number): Promise<LoopbackCallback> {
  return createLoopbackCallback(expectedState, timeoutMs);
}

export class GoogleIdentityClient {
  private sessionTokens: GoogleTokens | null = null;
  private readonly root: string;
  private readonly secretStore: SecretStore;
  private readonly fetchImpl: GoogleIdentityDeps["fetchImpl"];
  private readonly openBrowser: GoogleIdentityDeps["openBrowser"];
  private readonly loopback: GoogleIdentityDeps["loopback"];
  private readonly now: GoogleIdentityDeps["now"];

  constructor(root: string, deps: GoogleIdentityDeps = {}) {
    this.root = root;
    this.secretStore = deps.secretStore ?? new DpapiSecretStore(root);
    this.fetchImpl = deps.fetchImpl ?? defaultFetch;
    this.openBrowser = deps.openBrowser ?? defaultOpenBrowser;
    this.loopback = deps.loopback ?? defaultLoopback;
    this.now = deps.now ?? (() => new Date());
  }

  get storage(): SecretStore["backend"] | "none" {
    return this.secretStore.available ? this.secretStore.backend : "none";
  }

  configStatus(): { configured: boolean; missing: string[] } {
    const missing: string[] = [];
    const clientId = process.env[GOOGLE_OAUTH_CLIENT_ID_ENV];
    if (!clientId || clientId.trim().length === 0) missing.push(GOOGLE_OAUTH_CLIENT_ID_ENV);
    return { configured: missing.length === 0, missing };
  }

  isConfigured(): boolean {
    return this.configStatus().configured;
  }

  buildAuthUrl(options: {
    clientId: string;
    clientSecret?: string | null;
    redirectUri: string;
    state: string;
    codeChallenge: string;
    scopes?: readonly string[];
  }): string {
    const params = new URLSearchParams({
      client_id: options.clientId,
      redirect_uri: options.redirectUri,
      response_type: "code",
      scope: (options.scopes ?? GOOGLE_OAUTH_SCOPES).join(" "),
      state: options.state,
      code_challenge: options.codeChallenge,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
    });
    if (options.clientSecret) params.set("client_secret", options.clientSecret);
    return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
  }

  async exchangeCode(options: {
    clientId: string;
    clientSecret?: string | null;
    code: string;
    redirectUri: string;
    verifier: string;
  }): Promise<GoogleTokens> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: options.clientId,
      code: options.code,
      redirect_uri: options.redirectUri,
      code_verifier: options.verifier,
    });
    if (options.clientSecret) body.set("client_secret", options.clientSecret);
    const tokens = await exchangeAuthorizationCode(this.fetchImpl, GOOGLE_TOKEN_ENDPOINT, body);
    return tokens;
  }

  async userinfo(accessToken: string): Promise<{ sub: string; email: string | null; name: string | null }> {
    const response = await this.fetchImpl(GOOGLE_USERINFO_ENDPOINT, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const payload = await response.json();
    if (!response.ok || typeof payload.sub !== "string") {
      throw new OAuthFlowError(response.ok ? "malformed_userinfo" : `userinfo_${response.status}`);
    }
    return {
      sub: payload.sub as string,
      email: typeof payload.email === "string" ? payload.email : null,
      name: typeof payload.name === "string" ? payload.name : null,
    };
  }

  async revoke(token: string): Promise<void> {
    await revokeTokenRequest(this.fetchImpl, GOOGLE_REVOKE_ENDPOINT, token);
  }

  async login(): Promise<LoginResult> {
    const status = this.configStatus();
    if (!status.configured) {
      throw new OAuthConfigError("not_configured", status.missing);
    }
    const clientId = process.env[GOOGLE_OAUTH_CLIENT_ID_ENV]!.trim();
    const clientSecret = process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV]?.trim() || null;
    const { verifier, challenge } = createPkcePair();
    const state = randomBytes(16).toString("base64url");
    const callback = await this.loopback(state, GOOGLE_OAUTH_LOGIN_TIMEOUT_MS);
    const authUrl = this.buildAuthUrl({ clientId, clientSecret, redirectUri: callback.redirectUri, state, codeChallenge: challenge });
    this.openBrowser(authUrl);
    const { code } = await callback.wait();
    const tokens = await this.exchangeCode({ clientId, clientSecret, code, redirectUri: callback.redirectUri, verifier });
    const profile = await this.userinfo(tokens.accessToken);
    const identity: UserIdentity = {
      identityProvider: "google",
      googleSub: profile.sub,
      email: profile.email,
      name: profile.name,
      loggedInAt: this.now().toISOString(),
    };
    await mkdir(join(this.root, WORKSPACE_META_DIR), { recursive: true });
    await writeJsonAtomic(this.identityPath(), identity);
    this.sessionTokens = tokens;
    const storageReady = typeof this.secretStore.probe === "function"
      ? await this.secretStore.probe()
      : this.secretStore.available;
    if (tokens.refreshToken && storageReady) {
      await this.secretStore.set(REFRESH_TOKEN_KEY_PREFIX + profile.sub, tokens.refreshToken);
    }
    return { identity, storage: this.storage };
  }

  async refreshAccessToken(): Promise<GoogleTokens | null> {
    const identity = await this.loadIdentity();
    if (!identity) return null;
    if (this.sessionTokens) return this.sessionTokens;
    const refreshToken = await this.secretStore.get(REFRESH_TOKEN_KEY_PREFIX + identity.googleSub);
    if (!refreshToken) return null;
    const status = this.configStatus();
    if (!status.configured) return null;
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: process.env[GOOGLE_OAUTH_CLIENT_ID_ENV]!.trim(),
      refresh_token: refreshToken,
    });
    const clientSecret = process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV]?.trim() || null;
    if (clientSecret) body.set("client_secret", clientSecret);
    const tokens = await refreshTokenRequest(this.fetchImpl, GOOGLE_TOKEN_ENDPOINT, body);
    if (!tokens) return null;
    this.sessionTokens = tokens;
    return tokens;
  }

  async currentStatus(): Promise<IdentityStatus> {
    const status = this.configStatus();
    const identity = await this.loadIdentity();
    let session: IdentitySessionState = "none";
    let refreshStorage: SecretStore["backend"] | "none" = "none";
    if (identity) {
      refreshStorage = this.storage;
      if (this.sessionTokens) {
        session = "active";
      } else if (refreshStorage !== "none") {
        const hasRefresh = await this.secretStore.get(REFRESH_TOKEN_KEY_PREFIX + identity.googleSub);
        session = hasRefresh ? "refreshable" : "expired";
      } else {
        session = "expired";
      }
    }
    return { configured: status.configured, missingConfig: status.missing, identity, session, refreshStorage };
  }

  async logout(): Promise<void> {
    const identity = await this.loadIdentity();
    const refreshToken = identity ? await this.secretStore.get(REFRESH_TOKEN_KEY_PREFIX + identity.googleSub) : null;
    if (refreshToken) {
      await this.revoke(refreshToken);
    }
    if (identity) {
      await this.secretStore.delete(REFRESH_TOKEN_KEY_PREFIX + identity.googleSub);
    }
    this.sessionTokens = null;
    try {
      await rm(this.identityPath(), { force: true });
    } catch {
      // best-effort
    }
  }

  private async loadIdentity(): Promise<UserIdentity | null> {
    const result = await readJsonStrict<UserIdentity>(this.identityPath());
    if (!result.ok) return null;
    if (result.value.identityProvider !== "google" || typeof result.value.googleSub !== "string") return null;
    return result.value;
  }

  private identityPath(): string {
    return join(this.root, WORKSPACE_META_DIR, IDENTITY_FILE);
  }
}
