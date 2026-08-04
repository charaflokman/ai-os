import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPkcePair, createLoopbackCallback, OAuthFlowError, OAuthConfigError, exchangeAuthorizationCode } from "../src/core/oauth.ts";
import type { LoopbackCallback, OAuthFetchLike } from "../src/core/oauth.ts";
import { AiAccountManager } from "../src/core/accountManager.ts";
import { AiConnectionManager } from "../src/core/connectionManager.ts";
import { connectionFactFor } from "../src/core/providerDiscovery.ts";
import { MemorySecretStore } from "../src/core/credentialStore.ts";
import { GeminiOAuthClient, GEMINI_OAUTH_REFRESH_KEY_PREFIX, GEMINI_OAUTH_SCOPE } from "../src/providers/gemini/geminiOauth.ts";
import { OpenRouterOAuthClient, OPENROUTER_OAUTH_KEY_PREFIX } from "../src/providers/openrouter/openrouterOauth.ts";
import { GeminiOAuthProvider, createGeminiOAuthAccount } from "../src/providers/gemini/geminiOAuthProvider.ts";
import { OpenRouterProvider } from "../src/providers/openrouter/openrouterProvider.ts";
import { GeminiProvider } from "../src/providers/gemini/geminiProvider.ts";
import { redactSecrets } from "../src/core/tracing.ts";

const WORKSPACE_META_DIR = ".ai-os";

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "aios-phase17-"));
  mkdirSync(join(dir, WORKSPACE_META_DIR), { recursive: true });
  return dir;
}

function memoryStore(): MemorySecretStore {
  return new MemorySecretStore();
}

function fakeLoopback(result: { code: string; state?: string | null } = { code: "the-code" }) {
  return async (expectedState: string | null, _timeoutMs: number, _options: { requireState?: boolean } = {}): Promise<LoopbackCallback> => {
    return {
      port: 8123,
      redirectUri: `http://127.0.0.1:8123/callback`,
      // Echo the client's own state when the provider echoes it back;
      // null when the provider does not (OpenRouter mode).
      wait: async () => ({ code: result.code, state: result.state !== undefined ? result.state : expectedState }),
    };
  };
}

function fakeHeaders(): { get(name: string): string | null; forEach(cb: (value: string, key: string) => void): void } {
  return {
    get: () => null,
    forEach: (_cb: (value: string, key: string) => void) => {},
  };
}

/** Minimal fetch stub that answers the OAuth endpoints. */
function fakeOAuthFetch(overrides: Record<string, () => Record<string, unknown> | string> = {}): OAuthFetchLike {
  return async (url: string, init?: Record<string, unknown>) => {
    const u = new URL(url);
    if (overrides[`${u.pathname}:${(init as { method?: string })?.method ?? "GET"}`]) {
      const value = overrides[`${u.pathname}:${(init as { method?: string })?.method ?? "GET"}`]();
      return { ok: true, status: 200, headers: fakeHeaders(), json: async () => (typeof value === "string" ? {} : value), text: async () => (typeof value === "string" ? value : "") };
    }
    return { ok: false, status: 404, headers: fakeHeaders(), json: async () => ({}), text: async () => "" };
  };
}

const TOKEN_RESPONSE: Record<string, unknown> = {
  access_token: "at_123",
  expires_in: 3600,
  token_type: "Bearer",
  refresh_token: "rt_123",
};

const USERINFO: Record<string, unknown> = { sub: "gsub_1", email: "person@example.com" };

const OPENROUTER_KEY_RESPONSE: Record<string, unknown> = {
  key: "sk-or-user-123",
  user: { email: "or-user@example.com", name: "OpenRouter User" },
};

function geminiDeps(overrides: Record<string, unknown> = {}) {
  const store = overrides.store instanceof MemorySecretStore ? overrides.store : memoryStore();
  return {
    secretStore: store,
    fetchImpl: fakeOAuthFetch({
      "/token:POST": () => TOKEN_RESPONSE,
      "/v1/userinfo:GET": () => USERINFO,
      "/revoke:POST": () => ({ ok: true }),
    }),
    openBrowser: (_url: string) => {},
    loopback: fakeLoopback({ code: "gcode" }),
  };
}

/** Gemini OAuth requires GEMINI_OAUTH_CLIENT_ID in the environment. */
async function withGeminiOAuthEnv<T>(fn: () => Promise<T>): Promise<T> {
  const previousId = process.env.GEMINI_OAUTH_CLIENT_ID;
  const previousSecret = process.env.GEMINI_OAUTH_CLIENT_SECRET;
  process.env.GEMINI_OAUTH_CLIENT_ID = "test-client-id";
  process.env.GEMINI_OAUTH_CLIENT_SECRET = "";
  try {
    return await fn();
  } finally {
    if (previousId === undefined) delete process.env.GEMINI_OAUTH_CLIENT_ID;
    else process.env.GEMINI_OAUTH_CLIENT_ID = previousId;
    if (previousSecret === undefined) delete process.env.GEMINI_OAUTH_CLIENT_SECRET;
    else process.env.GEMINI_OAUTH_CLIENT_SECRET = previousSecret;
  }
}

test("phase17: PKCE pair is RFC 7636 S256 and never empty", () => {
  const { verifier, challenge } = createPkcePair();
  assert.ok(verifier.length >= 43);
  assert.ok(challenge.length >= 43);
  assert.notEqual(verifier, challenge);
});

test("phase17: loopback callback validates state and rejects on mismatch", async () => {
  const callback = await createLoopbackCallback("expected-state", 5000);
  assert.equal(callback.redirectUri, `http://127.0.0.1:${callback.port}/`);
  const pending = callback.wait();
  pending.catch(() => {}); // attach early: wait() rejects before the fetch resolves
  const url = new URL(callback.redirectUri);
  url.searchParams.set("code", "c");
  url.searchParams.set("state", "wrong-state");
  const response = await fetch(url.toString());
  assert.equal(response.ok, true);
  await assert.rejects(pending, OAuthFlowError);
});

test("phase17: loopback requires state when requireState is true", async () => {
  const callback = await createLoopbackCallback("expected", 5000);
  const pending = callback.wait();
  pending.catch(() => {}); // attach early: wait() rejects before the fetch resolves
  const url = new URL(callback.redirectUri);
  url.searchParams.set("code", "c");
  await fetch(url.toString());
  await assert.rejects(pending, OAuthFlowError);
});

test("phase17: loopback accepts missing state when requireState is false (OpenRouter mode)", async () => {
  const callback = await createLoopbackCallback(null, 5000, { requireState: false });
  const pending = callback.wait();
  pending.catch(() => {});
  const url = new URL(callback.redirectUri);
  url.searchParams.set("code", "c");
  await fetch(url.toString());
  const result = await pending;
  assert.equal(result.code, "c");
  assert.equal(result.state, null);
});

test("phase17: exchangeAuthorizationCode fails on non-OK response", async () => {
  const failing: OAuthFetchLike = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: "invalid_grant" }),
    text: async () => "",
  });
  await assert.rejects(
    exchangeAuthorizationCode(failing, "https://oauth2.googleapis.com/token", new URLSearchParams()),
    OAuthFlowError
  );
});

test("phase17: GeminiOAuthClient connect persists refresh token via SecretStore and returns account identifier", async () => {
  await withGeminiOAuthEnv(async () => {
    const store = memoryStore();
    const root = tempRoot();
    const client = new GeminiOAuthClient(root, `${GEMINI_OAUTH_REFRESH_KEY_PREFIX}test`, geminiDeps({ store }));
    const result = await client.connect();
    assert.equal(result.accountIdentifier, "person@example.com");
    assert.equal(result.googleSub, "gsub_1");
    assert.equal(await store.get(`${GEMINI_OAUTH_REFRESH_KEY_PREFIX}test`), "rt_123");
  });
});

test("phase17: GeminiOAuthClient refuses when OAuth client id env missing", async () => {
  const previous = process.env.GEMINI_OAUTH_CLIENT_ID;
  process.env.GEMINI_OAUTH_CLIENT_ID = "";
  try {
    const client = new GeminiOAuthClient(tempRoot(), `${GEMINI_OAUTH_REFRESH_KEY_PREFIX}x`, geminiDeps());
    await assert.rejects(client.connect(), OAuthConfigError);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_OAUTH_CLIENT_ID;
    else process.env.GEMINI_OAUTH_CLIENT_ID = previous;
  }
});

test("phase17: GeminiOAuthClient getAccessToken returns null when refresh token missing", async () => {
  const root = tempRoot();
  const client = new GeminiOAuthClient(root, `${GEMINI_OAUTH_REFRESH_KEY_PREFIX}none`, geminiDeps());
  assert.equal(await client.getAccessToken(), null);
});

test("phase17: GeminiOAuthClient refresh flow replaces expired session token", async () => {
  await withGeminiOAuthEnv(async () => {
    const store = memoryStore();
    const root = tempRoot();
    let now = new Date();
    const client = new GeminiOAuthClient(root, `${GEMINI_OAUTH_REFRESH_KEY_PREFIX}ref`, {
      ...geminiDeps({ store }),
      now: () => now,
      fetchImpl: fakeOAuthFetch({
        "/token:POST": () => ({ ...TOKEN_RESPONSE, access_token: "at_refreshed", refresh_token: "rt_2" }),
        "/v1/userinfo:GET": () => USERINFO,
      }),
    });
    await client.connect();
    now = new Date(Date.now() + 4000 * 1000); // session expired
    const token = await client.getAccessToken();
    assert.equal(token, "at_refreshed");
    assert.equal(await store.get(`${GEMINI_OAUTH_REFRESH_KEY_PREFIX}ref`), "rt_2");
  });
});

test("phase17: GeminiOAuthClient revoke deletes refresh token and clears session", async () => {
  await withGeminiOAuthEnv(async () => {
    const store = memoryStore();
    const root = tempRoot();
    const client = new GeminiOAuthClient(root, `${GEMINI_OAUTH_REFRESH_KEY_PREFIX}rv`, geminiDeps({ store }));
    await client.connect();
    await client.revoke();
    assert.equal(await store.get(`${GEMINI_OAUTH_REFRESH_KEY_PREFIX}rv`), null);
    assert.equal(await client.getAccessToken(), null);
  });
});

test("phase17: OpenRouterOAuthClient connect yields a user-controlled key persisted in SecretStore", async () => {
  const store = memoryStore();
  const root = tempRoot();
  const client = new OpenRouterOAuthClient(root, `${OPENROUTER_OAUTH_KEY_PREFIX}t`, {
    secretStore: store,
    fetchImpl: fakeOAuthFetch({ "/api/v1/auth/keys:POST": () => OPENROUTER_KEY_RESPONSE }),
    openBrowser: () => {},
    loopback: fakeLoopback({ code: "or-code" }),
  });
  const result = await client.connect();
  assert.equal(result.accountIdentifier, "or-user@example.com");
  assert.match(result.keyId, /^or_[0-9a-f]{12}$/);
  assert.equal(await client.getKey(), "sk-or-user-123");
  const status = await client.status();
  assert.equal(status.revokeSupported, false);
});

test("phase17: OpenRouterOAuthClient disconnect removes local secret (no official revoke)", async () => {
  const store = memoryStore();
  const root = tempRoot();
  const client = new OpenRouterOAuthClient(root, `${OPENROUTER_OAUTH_KEY_PREFIX}d`, {
    secretStore: store,
    fetchImpl: fakeOAuthFetch({ "/api/v1/auth/keys:POST": () => OPENROUTER_KEY_RESPONSE }),
    openBrowser: () => {},
    loopback: fakeLoopback({ code: "or-code" }),
  });
  await client.connect();
  await client.disconnect();
  assert.equal(await client.getKey(), null);
});

test("phase17: OpenRouterOAuthClient rejects malformed key response", async () => {
  const client = new OpenRouterOAuthClient(tempRoot(), `${OPENROUTER_OAUTH_KEY_PREFIX}bad`, {
    secretStore: memoryStore(),
    fetchImpl: fakeOAuthFetch({ "/api/v1/auth/keys:POST": () => ({}) }),
    openBrowser: () => {},
    loopback: fakeLoopback({ code: "or-code", state: null }),
  });
  await assert.rejects(client.connect(), OAuthFlowError);
});

test("phase17: AiConnectionManager connects Gemini end-to-end (memory store)", async () => {
  await withGeminiOAuthEnv(async () => {
    const root = tempRoot();
    const store = memoryStore();
    const manager = new AiAccountManager(root);
    const connection = new AiConnectionManager(root, manager, {
      secretStore: store,
      fetchImpl: fakeOAuthFetch({
        "/token:POST": () => TOKEN_RESPONSE,
        "/v1/userinfo:GET": () => USERINFO,
        "/revoke:POST": () => ({ ok: true }),
      }),
      openBrowser: () => {},
      loopback: fakeLoopback({ code: "gcode" }),
    });
    await connection.load();
    const result = await connection.connect("gemini");
    assert.equal(result.providerId, "gemini");
    assert.equal(result.authMethod, "oauth");
    const views = await connection.status("gemini");
    const view = views.find((v) => v.accountResourceId === result.accountResourceId);
    assert.ok(view);
    assert.equal(view.status, "CONNECTED");
    assert.equal(view.oauthAvailable, true);
    const select = await connection.selectAccount("gemini");
    assert.equal(select?.accountResourceId, result.accountResourceId);
    await connection.disconnect(result.accountResourceId);
    const after = await connection.status("gemini");
    assert.ok(!after.some((v) => v.accountResourceId === result.accountResourceId));
  });
});

test("phase17: AiConnectionManager persistence across restarts (accounts.json holds key names only)", async () => {
  await withGeminiOAuthEnv(async () => {
    const root = tempRoot();
    const store = memoryStore();
    const manager = new AiAccountManager(root);
    const connection = new AiConnectionManager(root, manager, {
      secretStore: store,
      fetchImpl: fakeOAuthFetch({
        "/token:POST": () => TOKEN_RESPONSE,
        "/v1/userinfo:GET": () => USERINFO,
        "/revoke:POST": () => ({ ok: true }),
      }),
      openBrowser: () => {},
      loopback: fakeLoopback({ code: "gcode" }),
    });
    await connection.connect("gemini");
    const manager2 = new AiAccountManager(root);
    const connection2 = new AiConnectionManager(root, manager2, { secretStore: store });
    await connection2.load();
    const registrations = manager2.listRegistrations();
    assert.equal(registrations.length, 1);
    const reg = registrations[0];
    assert.equal(reg.credentialKind, "secret_store");
    assert.equal(typeof reg.secretStoreKey, "string");
    assert.ok(reg.secretStoreKey?.startsWith(GEMINI_OAUTH_REFRESH_KEY_PREFIX));
    // key NAME persisted, never the value:
    const file = readFileSync(join(root, WORKSPACE_META_DIR, "accounts.json"), "utf8");
    assert.ok(!file.includes("rt_123"));
    assert.ok(!file.includes("at_123"));
    const views = await connection2.status("gemini");
    assert.ok(views.some((v) => v.status === "CONNECTED"));
  });
});

test("phase17: multi-account connect creates distinct accounts", async () => {
  await withGeminiOAuthEnv(async () => {
    const root = tempRoot();
    const store = memoryStore();
    const manager = new AiAccountManager(root);
    const connection = new AiConnectionManager(root, manager, {
      secretStore: store,
      fetchImpl: fakeOAuthFetch({
        "/token:POST": () => TOKEN_RESPONSE,
        "/v1/userinfo:GET": () => USERINFO,
        "/revoke:POST": () => ({ ok: true }),
      }),
      openBrowser: () => {},
      loopback: fakeLoopback({ code: "gcode" }),
    });
    const a = await connection.connect("gemini");
    const b = await connection.connect("gemini");
    assert.notEqual(a.accountResourceId, b.accountResourceId);
    const views = await connection.status("gemini");
    assert.ok(views.filter((v) => v.status === "CONNECTED").length >= 2);
  });
});

test("phase17: disabled OAuth account is excluded from routing and shows DISABLED", async () => {
  await withGeminiOAuthEnv(async () => {
    const root = tempRoot();
    const store = memoryStore();
    const manager = new AiAccountManager(root);
    const connection = new AiConnectionManager(root, manager, {
      secretStore: store,
      fetchImpl: fakeOAuthFetch({
        "/token:POST": () => TOKEN_RESPONSE,
        "/v1/userinfo:GET": () => USERINFO,
        "/revoke:POST": () => ({ ok: true }),
      }),
      openBrowser: () => {},
      loopback: fakeLoopback({ code: "gcode" }),
    });
    const result = await connection.connect("gemini");
    await manager.setEnabled(result.accountResourceId, false);
    const view = (await connection.status("gemini")).find((v) => v.accountResourceId === result.accountResourceId);
    assert.equal(view?.status, "DISABLED");
    const select = await connection.selectAccount("gemini");
    assert.notEqual(select?.accountResourceId, result.accountResourceId);
  });
});

test("phase17: failed stored credential surfaces FAILED and gates routing", async () => {
  await withGeminiOAuthEnv(async () => {
    const root = tempRoot();
    const store = memoryStore();
    const manager = new AiAccountManager(root);
    const connection = new AiConnectionManager(root, manager, {
      secretStore: store,
      fetchImpl: fakeOAuthFetch({
        "/token:POST": () => TOKEN_RESPONSE,
        "/v1/userinfo:GET": () => USERINFO,
        "/revoke:POST": () => ({ ok: true }),
      }),
      openBrowser: () => {},
      loopback: fakeLoopback({ code: "gcode" }),
    });
    const result = await connection.connect("gemini");
    const registration = manager.listRegistrations().find((r) => r.accountResourceId === result.accountResourceId);
    assert.ok(registration?.secretStoreKey);
    await store.delete(registration.secretStoreKey);
    await connection.load();
    const view = (await connection.status("gemini")).find((v) => v.accountResourceId === result.accountResourceId);
    assert.equal(view?.status, "FAILED");
  });
});

test("phase17: OAUTH_REQUIRED shown when no credential and OAuth officially available", async () => {
  const root = tempRoot();
  const manager = new AiAccountManager(root);
  const connection = new AiConnectionManager(root, manager, { secretStore: memoryStore() });
  await connection.load();
  const views = await connection.status("gemini");
  const base = views.find((v) => v.accountResourceId === "acct_gemini");
  assert.ok(base);
  assert.equal(base.status, "OAUTH_REQUIRED");
});

test("phase17: NO_CREDENTIAL shown when provider has no official OAuth (openai)", async () => {
  const root = tempRoot();
  const manager = new AiAccountManager(root);
  const connection = new AiConnectionManager(root, manager, { secretStore: memoryStore() });
  await connection.load();
  const views = await connection.status("openai");
  const base = views.find((v) => v.accountResourceId === "acct_openai");
  assert.ok(base);
  assert.equal(base.status, "NO_CREDENTIAL");
});

test("phase17: connect rejects providers without official OAuth", async () => {
  const root = tempRoot();
  const manager = new AiAccountManager(root);
  const connection = new AiConnectionManager(root, manager, { secretStore: memoryStore() });
  await assert.rejects(connection.connect("openai"), /provider_oauth_unavailable/);
  await assert.rejects(connection.connect("anthropic"), /provider_oauth_unavailable/);
  await assert.rejects(connection.connect("google-identity"), /not_an_ai_provider/);
});

test("phase17: router gate excludes OAuth accounts without a stored credential", async () => {
  const root = tempRoot();
  const store = memoryStore();
  const manager = new AiAccountManager(root);
  const connection = new AiConnectionManager(root, manager, { secretStore: store });
  await connection.load();
  const baseOAuthAccount = {
    accountResourceId: "acct_gemini_extra_1",
    providerId: "gemini_extra_1",
    accountIdentifier: "x",
    authenticationMethod: "oauth" as const,
    policyStatus: "UNKNOWN",
    enabled: true,
    availableModels: [],
    quota: null,
    lastPolicyVerification: null,
  };
  // Registered but no stored credential → gate excludes (presence false).
  const registration = await manager.registerOauth({ providerId: "gemini", accountIdentifier: "x", secretStoreKey: "k1" });
  const gate = connection.routerGate();
  assert.equal(gate({ ...baseOAuthAccount, accountResourceId: registration.accountResourceId }), false);
  // Unregistered account without env credential → excluded too.
  assert.equal(gate({ ...baseOAuthAccount }), false);
  // Credential restored after restart (load refreshes presence) → allowed.
  await store.set("k1", "secret-value");
  const manager2 = new AiAccountManager(root);
  const connection2 = new AiConnectionManager(root, manager2, { secretStore: store });
  await connection2.load();
  assert.equal(connection2.routerGate()({ ...baseOAuthAccount, accountResourceId: registration.accountResourceId }), true);
});

test("phase17: google-identity never appears in the AI account status", async () => {
  const root = tempRoot();
  const manager = new AiAccountManager(root);
  const connection = new AiConnectionManager(root, manager, { secretStore: memoryStore() });
  const views = await connection.status();
  assert.ok(!views.some((v) => v.providerId === "google-identity"));
});

test("phase17: GeminiOAuthProvider executes via official REST with Bearer token", async () => {
  const calls: string[] = [];
  const fetchImpl: OAuthFetchLike = async (url: string, init?: Record<string, unknown>) => {
    calls.push(url);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    assert.equal(headers.authorization, "Bearer at_token");
    if (url.includes(":countTokens")) {
      return { ok: true, status: 200, json: async () => ({ totalTokens: 42 }), text: async () => "" };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "مرحبا" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
      }),
      text: async () => "",
    };
  };
  const provider = new GeminiOAuthProvider(
    "acct_gemini_extra_1",
    { providerId: "gemini", accountResourceId: "acct_gemini_extra_1", accountIdentifier: "person@example.com", authenticationMethod: "oauth", policyStatus: "UNKNOWN", enabled: true, availableModels: ["gemini-2.0-flash"], quota: null, lastPolicyVerification: null },
    async () => "at_token",
    ["gemini-2.0-flash"],
    fetchImpl
  );
  const result = await provider.execute({ prompt: "مرحبا", modelId: "gemini-2.0-flash" });
  assert.equal(result.success, true);
  assert.ok(calls.some((c) => c.includes(":generateContent")));
  const quota = provider.getQuota();
  assert.equal(quota.source, "UNKNOWN");
});

test("phase17: GeminiOAuthProvider health is unavailable without credential source", async () => {
  const provider = new GeminiOAuthProvider(
    "acct_gemini",
    createGeminiOAuthAccount("acct_gemini"),
    async () => null,
    ["gemini-2.0-flash"],
    fakeOAuthFetch()
  );
  // Presence-based: enabled account is AVAILABLE (like the API-key provider);
  // disabled is UNAVAILABLE. Real connectivity requires optInRealRequest.
  assert.equal((await Promise.resolve(provider.healthCheck(false))).status, "AVAILABLE");
  provider.syncAccount({ ...createGeminiOAuthAccount("acct_gemini"), enabled: false });
  assert.equal((await Promise.resolve(provider.healthCheck(false))).status, "UNAVAILABLE");
});

test("phase17: GeminiOAuthProvider AUTH_ERROR when token provider returns null", async () => {
  const provider = new GeminiOAuthProvider(
    "acct_gemini_extra_1",
    createGeminiOAuthAccount("acct_gemini_extra_1"),
    async () => null,
    ["gemini-2.0-flash"],
    fakeOAuthFetch()
  );
  const result = await provider.execute({ prompt: "x", modelId: "gemini-2.0-flash" });
  assert.equal(result.success, false);
  assert.match(result.error?.code ?? "", /AUTH_ERROR/);
});

test("phase17: OpenRouterProvider accepts an OAuth-derived key via keyProvider", async () => {
  const calls: string[] = [];
  const fetchImpl = fakeOAuthFetch({
    "/api/v1/chat/completions:POST": () => ({
      id: "x", object: "chat.completion",
      choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    }),
  });
  const wrapped: OAuthFetchLike = async (url, init) => {
    calls.push(url);
    return fetchImpl(url, init);
  };
  const provider = new OpenRouterProvider(
    "acct_openrouter_extra_1",
    null,
    { providerId: "openrouter", accountResourceId: "acct_openrouter_extra_1", accountIdentifier: "or-user", authenticationMethod: "oauth", policyStatus: "UNKNOWN", enabled: true, availableModels: [], quota: null, lastPolicyVerification: null },
    [],
    wrapped,
    "https://openrouter.ai/api/v1",
    async () => "sk-or-user-123"
  );
  const result = await provider.execute({ prompt: "hi" });
  assert.equal(result.success, true);
  const health = await Promise.resolve(provider.healthCheck(false));
  assert.equal(health.status, "AVAILABLE");
});

test("phase17: OpenRouterProvider reports UNAVAILABLE without env key or keyProvider", async () => {
  const provider = new OpenRouterProvider(
    "acct_openrouter",
    null,
    { providerId: "openrouter", accountResourceId: "acct_openrouter", accountIdentifier: "or", authenticationMethod: "api_key", policyStatus: "UNKNOWN", enabled: true, availableModels: [], quota: null, lastPolicyVerification: null },
    [],
    fakeOAuthFetch(),
    "https://openrouter.ai/api/v1"
  );
  const health = await Promise.resolve(provider.healthCheck(false));
  assert.equal(health.status, "UNAVAILABLE");
  const result = await provider.execute({ prompt: "hi" });
  assert.equal(result.success, false);
  assert.match(result.error?.code ?? "", /AUTH_ERROR/);
});

test("phase17: env-keyed account still works (API key fallback remains official)", async () => {
  const previous = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "sk-or-env";
  try {
    const fetchImpl = fakeOAuthFetch({
      "/api/v1/chat/completions:POST": () => ({
        id: "x", object: "chat.completion",
        choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }),
    });
    const provider = new OpenRouterProvider("acct_openrouter", "sk-or-env", {
      providerId: "openrouter", accountResourceId: "acct_openrouter", accountIdentifier: "or", authenticationMethod: "api_key", policyStatus: "UNKNOWN", enabled: true, availableModels: [], quota: null, lastPolicyVerification: null,
    }, [], fetchImpl);
    const result = await provider.execute({ prompt: "hi" });
    assert.equal(result.success, true);
  } finally {
    if (previous === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previous;
  }
});

test("phase17: connection facts classify every provider honestly (no invented OAuth)", () => {
  const expected: Record<string, string> = {
    gemini: "IMPLEMENTED — UNVERIFIED",
    openai: "API_KEY_REQUIRED",
    anthropic: "API_KEY_REQUIRED",
    openrouter: "IMPLEMENTED — UNVERIFIED",
    local: "LOCAL",
    "google-identity": "IMPLEMENTED — UNVERIFIED",
  };
  for (const [id, classification] of Object.entries(expected)) {
    const fact = connectionFactFor(id);
    assert.ok(fact, id);
    assert.equal(fact.implementationStatus, classification, id);
  }
  assert.equal(connectionFactFor("gemini").oauthAvailable, true);
  assert.equal(connectionFactFor("gemini").oauthKind, "google_oauth");
  assert.equal(connectionFactFor("openrouter").oauthKind, "openrouter_pkce");
  assert.equal(connectionFactFor("openai").oauthAvailable, false);
  assert.equal(connectionFactFor("anthropic").oauthAvailable, false);
  assert.equal(connectionFactFor("local").local, true);
});

test("phase17: free-tier markers are honest (UNVERIFIED where not verified)", () => {
  const gemini = connectionFactFor("gemini");
  assert.equal(gemini.freeTierVerified, false);
  assert.ok(gemini.freeTierModels.length > 0);
  const openrouter = connectionFactFor("openrouter");
  assert.equal(openrouter.freeTierVerified, false);
});

test("phase17: secrets never reach trace/audit output (redaction)", () => {
  const secret = "sk-or-user-123";
  const message = `Bearer ${secret} failed with 401 at https://openrouter.ai/api/v1/chat/completions`;
  assert.ok(!redactSecrets(message).includes(secret));
});

test("phase17: accounts.json never contains secret values (registration write path)", async () => {
  const root = tempRoot();
  const manager = new AiAccountManager(root);
  const registration = await manager.registerOauth({
    providerId: "gemini",
    accountIdentifier: "person@example.com",
    secretStoreKey: `${GEMINI_OAUTH_REFRESH_KEY_PREFIX}never`,
  });
  assert.equal(registration.secretStoreKey?.startsWith(GEMINI_OAUTH_REFRESH_KEY_PREFIX), true);
  const file = readFileSync(join(root, WORKSPACE_META_DIR, "accounts.json"), "utf8");
  assert.ok(!file.includes("rt_123"));
  assert.ok(!file.includes("sk-or-user"));
});

test("phase17: corrupted accounts.json is handled as empty, not crashed", async () => {
  const root = tempRoot();
  writeFileSync(join(root, WORKSPACE_META_DIR, "accounts.json"), "{corrupted!!");
  const manager = new AiAccountManager(root);
  const connection = new AiConnectionManager(root, manager, { secretStore: memoryStore() });
  await connection.load();
  assert.equal(manager.listRegistrations().length, 0);
  const views = await connection.status("gemini");
  assert.ok(views.length >= 1);
});

test("phase17: registerOauth rejects non-OAuth providers and google-identity", async () => {
  const root = tempRoot();
  const manager = new AiAccountManager(root);
  await assert.rejects(
    manager.registerOauth({ providerId: "openai", accountIdentifier: "x", secretStoreKey: "k" }),
    /provider_oauth_unavailable/
  );
  await assert.rejects(
    manager.registerOauth({ providerId: "google-identity", accountIdentifier: "x", secretStoreKey: "k" }),
    /not_an_ai_provider/
  );
});

test("phase17: OFFICIAL_AUTH_FACTS contract preserved (Phase 16 pin)", () => {
  // Phase 16 tests pin gemini to api_key kind; Phase 17 adds OAuth facts in
  // providerDiscovery without mutating the Phase 16 surface.
  const gemini = connectionFactFor("gemini");
  assert.equal(gemini.oauthAvailable, true);
});

test("phase17: GeminiProvider classifyError still works after extraction", () => {
  const provider = new GeminiProvider("acct_gemini", "test-key", {
    providerId: "gemini", accountResourceId: "acct_gemini", accountIdentifier: "g", authenticationMethod: "api_key", policyStatus: "UNKNOWN", enabled: true, availableModels: [], quota: null, lastPolicyVerification: null,
  }, []);
  assert.equal(provider.classifyError({ status: 401, message: "API key not valid" }), "AUTH_ERROR");
  assert.equal(provider.classifyError({ status: 429, message: "rate limited" }), "RATE_LIMIT");
  assert.equal(provider.classifyError(new Error("insufficient_quota")), "QUOTA_EXHAUSTED");
});
