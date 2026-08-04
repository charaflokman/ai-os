import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";

/**
 * Phase 17 — shared OAuth 2.0 machinery (PKCE + loopback) used by every
 * official OAuth integration:
 *  - Google identity (app login only, Phase 16)
 *  - Gemini API OAuth (official Google OAuth, generative-language scope)
 *  - OpenRouter OAuth (official PKCE flow that yields a user-controlled
 *    API key)
 *
 * All flows are RFC 7636 PKCE with a one-shot loopback listener bound to
 * 127.0.0.1 (RFC 8252-style native/desktop). No background server is started.
 *
 * Security contract: tokens and keys travel through injected fetch calls
 * only; nothing here logs or prints a value. `state` is validated whenever
 * the provider echoes it back; PKCE remains the primary CSRF protection for
 * flows where the provider does not echo state (documented per client).
 */

export class OAuthConfigError extends Error {
  readonly reason: string;
  readonly missing: string[];
  constructor(reason: string, missing: string[]) {
    super(`oauth_config:${reason}:${missing.join(",")}`);
    this.name = "OAuthConfigError";
    this.reason = reason;
    this.missing = missing;
  }
}

export class OAuthFlowError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`oauth_flow:${reason}`);
    this.name = "OAuthFlowError";
    this.reason = reason;
  }
}

export interface LoopbackCallback {
  port: number;
  redirectUri: string;
  wait(): Promise<{ code: string; state: string | null }>;
}

export interface OAuthFetchLike {
  (url: string, init?: Record<string, unknown>): Promise<{
    ok: boolean;
    status: number;
    json(): Promise<Record<string, unknown>>;
    text(): Promise<string>;
  }>;
}

/** RFC 7636 PKCE pair (S256). */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/**
 * One-shot loopback listener. When `expectedState` is provided the returned
 * callback rejects on state mismatch. When the provider does not echo state
 * (OpenRouter), pass `expectedState = null` and `requireState = false`; PKCE
 * remains the protection and a state echoed by the provider is still
 * validated when it matches the expectation.
 */
export async function createLoopbackCallback(
  expectedState: string | null,
  timeoutMs: number,
  options: { requireState?: boolean } = {}
): Promise<LoopbackCallback> {
  const requireState = options.requireState ?? true;
  let settled = false;
  let resolveCallback: (value: { code: string; state: string | null }) => void = () => {};
  let rejectCallback: (error: Error) => void = () => {};
  const pending = new Promise<{ code: string; state: string | null }>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><meta charset='utf-8'><h1>AI OS</h1><p>تم الربط — يمكنك إغلاق هذه النافذة.</p>");
    if (code && !settled) {
      settled = true;
      server.close();
      resolveCallback({ code, state });
    }
  });
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    server.close();
    rejectCallback(new OAuthFlowError("timeout"));
  }, timeoutMs);

  await new Promise<void>((resolve, reject) => {
    server.on("error", (error) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        rejectCallback(error);
      }
      reject(error);
    });
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new OAuthFlowError("loopback_failed");
  }
  const port = address.port;
  return {
    port,
    redirectUri: `http://127.0.0.1:${port}/`,
    wait: async () => {
      const result = await pending;
      if (expectedState !== null) {
        if (result.state !== expectedState) {
          throw new OAuthFlowError("state_mismatch");
        }
      } else if (requireState && result.state === null) {
        throw new OAuthFlowError("state_missing");
      }
      return result;
    },
  };
}

export function defaultOpenBrowser(url: string): void {
  const command = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.unref();
  } catch {
    // Opening a browser is best-effort; the URL is printed instead.
  }
}

export function defaultFetch(url: string, init?: Record<string, unknown>): Promise<{
  ok: boolean;
  status: number;
  json(): Promise<Record<string, unknown>>;
  text(): Promise<string>;
}> {
  return fetch(url, { ...(init as RequestInit | undefined) }) as Promise<{
    ok: boolean;
    status: number;
    json(): Promise<Record<string, unknown>>;
    text(): Promise<string>;
  }>;
}

export interface TokenExchangeResult {
  accessToken: string;
  refreshToken: string | null;
  expiresInSeconds: number;
}

/**
 * POST `grant_type=authorization_code` to the token endpoint. Returns
 * normalized tokens; throws OAuthFlowError on non-OK responses or a payload
 * without `access_token`. The payload is never returned wholesale.
 */
export async function exchangeAuthorizationCode(
  fetchImpl: OAuthFetchLike,
  endpoint: string,
  body: URLSearchParams
): Promise<TokenExchangeResult> {
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const payload = await response.json();
  if (!response.ok || typeof payload.access_token !== "string") {
    throw new OAuthFlowError(response.ok ? "malformed_token_response" : `token_endpoint_${response.status}`);
  }
  return {
    accessToken: payload.access_token as string,
    refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : null,
    expiresInSeconds: typeof payload.expires_in === "number" ? payload.expires_in : 0,
  };
}

/**
 * POST `grant_type=refresh_token`. Returns null on failure (including
 * invalid/revoked refresh tokens) — callers must report the failure
 * honestly, never invent a token.
 */
export async function refreshTokenRequest(
  fetchImpl: OAuthFetchLike,
  endpoint: string,
  body: URLSearchParams
): Promise<TokenExchangeResult | null> {
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const payload = await response.json();
    if (!response.ok || typeof payload.access_token !== "string") return null;
    return {
      accessToken: payload.access_token as string,
      refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : null,
      expiresInSeconds: typeof payload.expires_in === "number" ? payload.expires_in : 0,
    };
  } catch {
    return null;
  }
}

/** Best-effort token revocation (POST). Failures are swallowed; the caller
 *  reports revocation status honestly via status, never throws. */
export async function revokeTokenRequest(
  fetchImpl: OAuthFetchLike,
  endpoint: string,
  token: string
): Promise<void> {
  try {
    await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    });
  } catch {
    // best effort
  }
}
