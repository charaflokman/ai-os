import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPhase2SystemWithAccounts } from "../src/core/system.ts";
import { OFFICIAL_AUTH_FACTS, AiAccountManager, isValidAccountEnvName, ACCOUNT_ENV_NAME_RE } from "../src/core/accountManager.ts";
import { providerPricingFact, pricingTierFor } from "../src/core/pricing.ts";
import type { PowerShellRunner } from "../src/core/credentialStore.ts";
import { MemorySecretStore, DpapiSecretStore } from "../src/core/credentialStore.ts";
import type { GoogleIdentityDeps } from "../src/core/identity.ts";
import { GoogleIdentityClient, GOOGLE_OAUTH_CLIENT_ID_ENV, GOOGLE_OAUTH_CLIENT_SECRET_ENV, OAuthConfigError, OAuthFlowError, createPkcePair, REFRESH_TOKEN_KEY_PREFIX } from "../src/core/identity.ts";
import { readJsonStrict } from "../src/core/atomicStore.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { readFile } from "node:fs/promises";

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), "p16-test-"));
}

function fakeFetch(routes: {
  token?: { ok: boolean; status: number; body: Record<string, unknown> };
  userinfo?: { ok: boolean; status: number; body: Record<string, unknown> };
  revoke?: { ok: boolean; status: number };
}): GoogleIdentityDeps["fetchImpl"] {
  return async (url) => {
    if (url.includes("token")) {
      const route = routes.token ?? { ok: true, status: 200, body: { access_token: "at", refresh_token: "rt", expires_in: 3600 } };
      return { ok: route.ok, status: route.status, json: async () => route.body, text: async () => "" };
    }
    if (url.includes("userinfo")) {
      const route = routes.userinfo ?? { ok: true, status: 200, body: { sub: "sub-1", email: "u@e.com", name: "U" } };
      return { ok: route.ok, status: route.status, json: async () => route.body, text: async () => "" };
    }
    return { ok: routes.revoke?.ok ?? true, status: routes.revoke?.status ?? 200, json: async () => ({}), text: async () => "" };
  };
}

function fakeLoopback(code = "c1", state?: string): GoogleIdentityDeps["loopback"] {
  return async (expectedState) => {
    const effectiveState = state ?? expectedState;
    return {
      port: 0,
      redirectUri: "http://127.0.0.1:0/",
      wait: async () => {
        if (effectiveState !== expectedState) throw new OAuthFlowError("state_mismatch");
        return { code, state: effectiveState };
      },
    };
  };
}

function withClientId(clientId: string, clientSecret: string | null, fn: () => Promise<void>): Promise<void> {
  const oldId = process.env[GOOGLE_OAUTH_CLIENT_ID_ENV];
  const oldSecret = process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV];
  process.env[GOOGLE_OAUTH_CLIENT_ID_ENV] = clientId;
  if (clientSecret === null) delete process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV];
  else process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV] = clientSecret;
  return fn().finally(() => {
    if (oldId === undefined) delete process.env[GOOGLE_OAUTH_CLIENT_ID_ENV];
    else process.env[GOOGLE_OAUTH_CLIENT_ID_ENV] = oldId;
    if (oldSecret === undefined) delete process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV];
    else process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV] = oldSecret;
  });
}

test("pricing: mock accounts are never free", () => {
  assert.equal(pricingTierFor("gemini-2.5-flash", "google_gemini", "mock-gemini"), "unknown");
  assert.equal(pricingTierFor("gpt-4o", "openai", "mock-openai"), "unknown");
  assert.equal(providerPricingFact("google_gemini", "mock-gemini").official, false);
  assert.equal(pricingTierFor("gemini-2.5-flash", "google_gemini", "gemini"), "free_tier");
  assert.equal(pricingTierFor("gemini-2.5-pro", "google_gemini", "gemini"), "paid");
  assert.equal(pricingTierFor("gpt-4o", "openai", "openai"), "paid");
  assert.equal(pricingTierFor("llama3.1", "local", "local"), "local");
  assert.equal(pricingTierFor("claude-3-5-sonnet", "anthropic", "anthropic"), "paid");
});

test("accounts: env-name validation", () => {
  assert.equal(isValidAccountEnvName("GEMINI_API_KEY_EXTRA_1"), true);
  assert.equal(isValidAccountEnvName("OPENROUTER_API_KEY"), true);
  assert.equal(isValidAccountEnvName("GEMINI_API_KEY_extra_1"), false);
  assert.equal(isValidAccountEnvName("X_GEMINI_API_KEY_1"), false);
  assert.ok(ACCOUNT_ENV_NAME_RE.test("GEMINI_API_KEY_EXTRA_1"));
});

test("accounts: register/unregister/disable/verify/persist roundtrip", async () => {
  const root = tmpRoot();
  const manager = new AiAccountManager(root, {});
  assert.equal(manager.registrations.length, 0);
  await manager.register({ providerId: "gemini", accountIdentifier: "حساب تجريبي", envName: "GEMINI_API_KEY_EXTRA_1" });
  await manager.register({ providerId: "openai", accountIdentifier: "حساب تجريبي 2", envName: "OPENAI_API_KEY_EXTRA_1" });
  assert.equal(manager.registrations.length, 2);
  await assert.rejects(() => manager.register({ providerId: "gemini", envName: "GEMINI_API_KEY_EXTRA_1" }), /account_already_registered/);
  await assert.rejects(() => manager.register({ providerId: "local", envName: "OLLAMA_API_KEY" }), /multi_account_unsupported|provider_auth_not_registrable/);
  await assert.rejects(() => manager.register({ providerId: "unknown" }), /unsupported_provider/);

  const extra = manager.registrations.find((r) => r.providerId === "gemini")!;
  assert.equal(extra.accountResourceId, "acct_gemini_extra_1");
  assert.equal(extra.envName, "GEMINI_API_KEY_EXTRA_1");

  await manager.setEnabled(extra.accountResourceId, false);
  assert.equal(manager.registrations.find((r) => r.accountResourceId === extra.accountResourceId)!.enabled, false);

  await manager.verifyAll();
  for (const entry of manager.listRegistrations()) {
    assert.ok(entry.lastVerified !== null, "lastVerified مكتوب بعد verifyAll");
  }

  await manager.save();
  const reloaded = new AiAccountManager(root, {});
  await reloaded.load();
  assert.equal(reloaded.registrations.length, 2);
  assert.equal(reloaded.registrations.find((r) => r.accountResourceId === extra.accountResourceId)!.enabled, false);

  await manager.unregister(extra.accountResourceId);
  assert.equal(manager.registrations.length, 1);
});

test("accounts: routerGate honors registration enabled + env presence", async () => {
  const root = tmpRoot();
  const manager = new AiAccountManager(root, {});
  const gate = manager.routerGate();
  const account = { accountResourceId: "acct_gemini", providerId: "gemini", accountIdentifier: "a", authenticationMethod: "api_key" as const, policyStatus: "UNKNOWN" as const, enabled: true, availableModels: [], quota: null, lastPolicyVerification: null };
  assert.equal(gate(account), false, "gemini بدون env → محجوب");
  const mockAccount = { ...account, accountResourceId: "acct_mock_gemini", providerId: "mock-gemini", authenticationMethod: "mock" as const };
  assert.equal(gate(mockAccount), true, "mock مستثنى");
  const localAccount = { ...account, accountResourceId: "acct_local", providerId: "local", authenticationMethod: "local" as const };
  assert.equal(gate(localAccount), true, "local مستثنى");
  const envName = "GEMINI_API_KEY_EXTRA_9";
  const old = process.env[envName];
  process.env[envName] = "sk-fake";
  try {
    await manager.register({ providerId: "gemini", accountIdentifier: "ب", envName });
    const extraId = manager.registrations[0].accountResourceId;
    const extraAccount = { ...account, accountResourceId: extraId, providerId: "gemini_extra_0", enabled: true };
    assert.equal(gate(extraAccount), true, "حساب إضافي مع env → مسموح");
    await manager.setEnabled(extraId, false);
    assert.equal(gate(extraAccount), false, "حساب إضافي معطل → محجوب");
  } finally {
    if (old === undefined) delete process.env[envName];
    else process.env[envName] = old;
  }
});

test("identity: login stores only non-secret profile + refresh via secret store", async () => {
  const root = tmpRoot();
  const store = new MemorySecretStore();
  let fetchedToken = false;
  let fetchedUserinfo = false;
  const client = new GoogleIdentityClient(root, {
    secretStore: store,
    openBrowser: () => {},
    loopback: async () => ({
      port: 9999,
      redirectUri: "http://127.0.0.1:9999/",
      wait: async () => ({ code: "fake-code", state: "state-1" }),
    }),
    fetchImpl: async (url) => {
      if (url.includes("token")) {
        fetchedToken = true;
        return { ok: true, status: 200, json: async () => ({ access_token: "at-fake", refresh_token: "rt-fake", expires_in: 3600 }), text: async () => "" };
      }
      if (url.includes("userinfo")) {
        fetchedUserinfo = true;
        return { ok: true, status: 200, json: async () => ({ sub: "sub-123", email: "u@example.com", name: "U" }), text: async () => "" };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
    },
  });

  const clientId = "cid.test";
  const old = [process.env[GOOGLE_OAUTH_CLIENT_ID_ENV], process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV]];
  process.env[GOOGLE_OAUTH_CLIENT_ID_ENV] = clientId;
  process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV] = "csecret";
  try {
    const result = await client.login();
    assert.equal(result.identity.googleSub, "sub-123");
    assert.equal(result.storage, "memory");
    assert.ok(fetchedToken && fetchedUserinfo);

    const profile = await readJsonStrict(root + "/.ai-os/identity.json");
    assert.ok(profile.ok);
    const raw = JSON.stringify(profile.value);
    assert.ok(!raw.includes("at-fake") && !raw.includes("rt-fake") && !raw.includes("fake-code"), "identity.json خالٍ من الأسرار");

    const status = await client.currentStatus();
    assert.equal(status.session, "active");
    assert.equal(status.identity?.email, "u@example.com");

    const stored = await store.get("google:refresh:sub-123");
    assert.equal(stored, "rt-fake");
  } finally {
    process.env[GOOGLE_OAUTH_CLIENT_ID_ENV] = old[0];
    if (old[1] === undefined) delete process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV];
    else process.env[GOOGLE_OAUTH_CLIENT_SECRET_ENV] = old[1];
  }
});

test("identity: login without client id fails with config error", async () => {
  const root = tmpRoot();
  const client = new GoogleIdentityClient(root, { secretStore: new MemorySecretStore() });
  const old = process.env[GOOGLE_OAUTH_CLIENT_ID_ENV];
  delete process.env[GOOGLE_OAUTH_CLIENT_ID_ENV];
  try {
    await assert.rejects(() => client.login(), OAuthConfigError);
  } finally {
    if (old !== undefined) process.env[GOOGLE_OAUTH_CLIENT_ID_ENV] = old;
  }
});

test("system: createPhase2SystemWithAccounts wires extra providers, policies, credentials", () => {
  const root = tmpRoot();
  const system = createPhase2SystemWithAccounts(root, {
    extraAccounts: [
      { providerId: "gemini", accountResourceId: "acct_gemini_extra_0", accountIdentifier: "تجريبي", envName: "GEMINI_API_KEY_EXTRA_1", enabled: true, registeredAt: "2026-08-02T00:00:00.000Z" },
    ],
  });
  const extraProvider = system.providers.find((p) => p.providerId === "gemini_extra_0");
  assert.ok(extraProvider, "مزوّد الحساب الإضافي موجود");
  assert.equal(extraProvider.getAccount().accountIdentifier, "تجريبي");
  assert.ok(extraProvider.getAccount().availableModels.length > 0);

  const extraAccount = system.accountRegistry.get("acct_gemini_extra_0");
  assert.ok(extraAccount);
  assert.equal(extraAccount.enabled, true);

  const credRef = system.accountRegistry.getCredentialRef("acct_gemini_extra_0");
  assert.ok(credRef);
  assert.equal(credRef.secretName, "GEMINI_API_KEY_EXTRA_1");
  assert.equal(credRef.secretBackend, "environment");

  const policy = system.policyEngine.getPolicy("gemini_extra_0");
  assert.ok(policy, "سياسة الحساب الإضافي موجودة");

  const gate = (a: { providerId: string }) => a.providerId !== "gemini_extra_0";
  const gated = createPhase2SystemWithAccounts(root, {
    accountGate: gate,
    extraAccounts: [
      { providerId: "gemini", accountResourceId: "acct_gemini_extra_0", accountIdentifier: "تجريبي", envName: "GEMINI_API_KEY_EXTRA_1", enabled: true, registeredAt: "2026-08-02T00:00:00.000Z" },
    ],
  });
  const plan = gated.router.buildResourcePlan(
    { taskId: "t1", objective: "x", priority: "normal", createdAt: "2026-08-02T00:00:00.000Z" },
    { reasoningComplexity: "low", codingComplexity: "low", researchComplexity: "low", contextRequirements: "standard", expectedInputTokens: 100, expectedOutputTokens: 100, risk: "low" },
  );
  assert.ok(!plan.legalCandidates.some((r) => r.providerId === "gemini_extra_0"), "الحساب المرفوض من الـ gate غير موجود في المرشحين");
});

test("facts: official auth table is honest", () => {
  assert.equal(OFFICIAL_AUTH_FACTS.gemini.kind, "api_key");
  assert.equal(OFFICIAL_AUTH_FACTS.openai.official, true);
  assert.equal(OFFICIAL_AUTH_FACTS.local.kind, "local");
  assert.equal(OFFICIAL_AUTH_FACTS.local.official, true);
  assert.equal(OFFICIAL_AUTH_FACTS["google-identity"].kind, "oauth");
  assert.equal(OFFICIAL_AUTH_FACTS.gemini.multipleAccounts, true);
  assert.equal(OFFICIAL_AUTH_FACTS.anthropic.multipleAccounts, true);
});

test("pkce: verifier has valid challenge", async () => {
  const { verifier, challenge } = createPkcePair();
  const { createHash } = await import("node:crypto");
  assert.equal(verifier.length >= 43, true);
  assert.equal(challenge, createHash("sha256").update(verifier).digest("base64url"));
});

test("identity: state mismatch is rejected", async () => {
  const root = tmpRoot();
  const client = new GoogleIdentityClient(root, {
    secretStore: new MemorySecretStore(),
    openBrowser: () => {},
    loopback: fakeLoopback("c1", "wrong-state"),
    fetchImpl: fakeFetch({}),
  });
  await withClientId("cid", "cs", async () => {
    await assert.rejects(() => client.login(), /state_mismatch|oauth_flow/);
  });
});

test("identity: token endpoint failure surfaces OAuthFlowError", async () => {
  const root = tmpRoot();
  const client = new GoogleIdentityClient(root, {
    secretStore: new MemorySecretStore(),
    openBrowser: () => {},
    loopback: fakeLoopback(),
    fetchImpl: fakeFetch({ token: { ok: false, status: 400, body: {} } }),
  });
  await withClientId("cid", "cs", async () => {
    await assert.rejects(() => client.login(), OAuthFlowError);
  });
});

test("identity: refresh from stored token on a fresh client", async () => {
  const root = tmpRoot();
  const store = new MemorySecretStore();
  const client = new GoogleIdentityClient(root, { secretStore: store, openBrowser: () => {}, loopback: fakeLoopback(), fetchImpl: fakeFetch({}) });
  await withClientId("cid", "cs", async () => {
    await client.login();
    assert.equal(await store.get(REFRESH_TOKEN_KEY_PREFIX + "sub-1"), "rt");
  });

  const fresh = new GoogleIdentityClient(root, { secretStore: store, fetchImpl: fakeFetch({}) });
  const tokens = await fresh.refreshAccessToken();
  assert.ok(tokens, "refresh يعيد tokens من المخزن");
  assert.equal(tokens!.accessToken, "at");

  const status = await fresh.currentStatus();
  assert.equal(status.session, "active");
});

test("identity: logout revokes, deletes store entry and profile", async () => {
  const root = tmpRoot();
  const store = new MemorySecretStore();
  let revoked = false;
  const client = new GoogleIdentityClient(root, {
    secretStore: store,
    openBrowser: () => {},
    loopback: fakeLoopback(),
    fetchImpl: fakeFetch({}),
  });
  let id = "cid";
  await withClientId(id, "cs", async () => {
    await client.login();
  });
  const revoker = new GoogleIdentityClient(root, {
    secretStore: store,
    fetchImpl: fakeFetch({ revoke: { ok: true, status: 200 } }),
  });
  await withClientId(id, "cs", async () => {
    await revoker.logout();
  });
  assert.equal(await store.get(REFRESH_TOKEN_KEY_PREFIX + "sub-1"), null);
  const status = await revoker.currentStatus();
  assert.equal(status.identity, null);
  assert.equal(status.session, "none");
});

test("accounts: applyEnabled propagates to a real AccountRegistry", async () => {
  const root = tmpRoot();
  const manager = new AiAccountManager(root, {});
  const registry = new AccountRegistry();
  const baseAccount = {
    accountResourceId: "acct_gemini",
    providerId: "gemini",
    accountIdentifier: "gemini-api",
    authenticationMethod: "api_key" as const,
    policyStatus: "UNKNOWN" as const,
    enabled: true,
    availableModels: ["gemini-2.5-flash"],
    quota: null,
    lastPolicyVerification: null,
  };
  registry.register(baseAccount);
  await manager.register({ providerId: "gemini", accountIdentifier: "إضافي", envName: "GEMINI_API_KEY_EXTRA_5" });
  const registration = manager.registrations[0];
  const { account, credential } = manager.resourceFor(registration, baseAccount);
  assert.equal(account.enabled, true);
  registry.register(account, credential);
  assert.equal(registry.get(registration.accountResourceId)!.enabled, true);
  await manager.setEnabled(registration.accountResourceId, false);
  manager.applyEnabled(registry);
  assert.equal(registry.get(registration.accountResourceId)!.enabled, false);
  assert.equal(registry.get("acct_gemini")!.enabled, true, "الحساب الأساسي غير معطّل");
});

test("accounts: persisted file stores names only, never values", async () => {
  const root = tmpRoot();
  const manager = new AiAccountManager(root, {});
  const envName = "GEMINI_API_KEY_EXTRA_7";
  const old = process.env[envName];
  process.env[envName] = "sk-super-secret-value";
  try {
    await manager.register({ providerId: "gemini", accountIdentifier: "سري", envName });
  } finally {
    if (old === undefined) delete process.env[envName];
    else process.env[envName] = old;
  }
  await manager.save();
  const raw = await readFile(join(root, ".ai-os", "accounts.json"), "utf8");
  assert.ok(raw.includes(envName), "اسم المتغير مخزّن");
  assert.ok(!raw.includes("sk-super-secret-value"), "القيمة لا تُخزّن أبدًا");
});

test("secret store: memory store roundtrip", async () => {
  const store = new MemorySecretStore();
  assert.equal(store.available, true);
  assert.equal(store.backend, "memory");
  await store.set("k1", "v1");
  assert.equal(await store.get("k1"), "v1");
  await store.delete("k1");
  assert.equal(await store.get("k1"), null);
});

test("secret store: dpapi store uses injected runner and persists encoded files", async () => {
  const root = tmpRoot();
  const calls: string[] = [];
  const fakeRunner: PowerShellRunner = async (script, input) => {
    calls.push(script);
    if (script.includes("Unprotect")) return Buffer.from(input, "base64").toString("utf8");
    return Buffer.from(input).toString("base64");
  };
  const store = new DpapiSecretStore(root, fakeRunner);
  assert.equal(store.available, false, "available يبقى false قبل probe");
  assert.equal(await store.probe(), true, "probe مع runner ناجح");
  assert.equal(store.available, true);
  await store.set("dpapi-key", "plain-secret");
  assert.equal(await store.get("dpapi-key"), "plain-secret");
  const files = await import("node:fs/promises").then((m) => m.readdir(join(root, ".ai-os", "secretstore")));
  assert.equal(files.length, 1);
  const stored = await readFile(join(root, ".ai-os", "secretstore", files[0]), "utf8");
  assert.ok(!stored.includes("plain-secret"), "القيمة مشفّرة (base64 blob) لا نصّية");
  assert.ok(calls.length >= 2, "runner استُدعي للتعمية وفك التعمية");
});

test("secret store: dpapi reports unavailable when runner fails", async () => {
  const store = new DpapiSecretStore(tmpRoot(), async () => {
    throw new Error("powershell missing");
  });
  assert.equal(store.available, false, "available يبقى false قبل probe");
  assert.equal(await store.probe(), false, "probe يفشل مع runner معطوب");
  assert.equal(store.available, false);
});

test("system: router with gate blocks credential-less real providers", () => {
  const root = tmpRoot();
  const envName = "GEMINI_API_KEY_EXTRA_11";
  const old = process.env[envName];
  process.env[envName] = "sk-extra";
  try {
    const manager = new AiAccountManager(root, {});
    const gate = manager.routerGate();
    const system = createPhase2SystemWithAccounts(root, {
      accountGate: gate,
      extraAccounts: [
        { providerId: "gemini", accountResourceId: "acct_gemini_extra_1", accountIdentifier: "مفتاح ثانٍ", envName, enabled: true, registeredAt: "2026-08-02T00:00:00.000Z" },
      ],
    });
    manager.applyEnabled(system.accountRegistry);

    const extraProvider = system.providers.find((p) => p.providerId === "gemini_extra_1");
    assert.ok(extraProvider, "مزوّد الحساب الإضافي مربوط");
    assert.equal(system.accountRegistry.get("acct_gemini_extra_1")!.enabled, true);

    const baseGemini = system.providers.find((p) => p.providerId === "gemini")!.getAccount();
    assert.equal(gate(baseGemini), false, "gemini الأساسي بلا مفتاح → محجوب من الـ gate");
    assert.equal(gate(extraProvider.getAccount()), true, "الحساب الإضافي بمفتاح → مسموح من الـ gate");

    const plan = system.router.buildResourcePlan(
      { taskId: "t2", objective: "x", priority: "normal", createdAt: "2026-08-02T00:00:00.000Z" },
      { reasoningComplexity: "medium", codingComplexity: "medium", researchComplexity: "low", contextRequirements: "standard", expectedInputTokens: 100, expectedOutputTokens: 100, risk: "medium" },
    );
    assert.ok(!plan.legalCandidates.some((r) => r.providerId === "gemini"), "الحساب الأساسي بلا مفتاح غير موجود في المرشحين");
    assert.ok(!plan.legalCandidates.some((r) => r.providerId === "anthropic" || r.providerId === "openai"), "بقية المزوّدين بلا مفاتيح محجوبون");
  } finally {
    if (old === undefined) delete process.env[envName];
    else process.env[envName] = old;
  }
});

// ===========================================================================
// Fallback behavior with the account gate (G) — fallback routes must apply
// the same availability filter as primary candidates.
// ===========================================================================
test("system: fallbackRoutes applies the account gate (disabled/credential-less accounts are not fallbacks)", async () => {
  const root = tmpRoot();
  const envName = "OPENROUTER_API_KEY_EXTRA_21";
  const old = process.env[envName];
  process.env[envName] = "sk-extra";
  try {
    const manager = new AiAccountManager(root, {});
    const system = createPhase2SystemWithAccounts(root, {
      accountGate: manager.routerGate(),
      extraAccounts: [
        { providerId: "openrouter", accountResourceId: "acct_openrouter_extra_1", accountIdentifier: "مفتاح ثانٍ", envName, enabled: true, registeredAt: "2026-08-02T00:00:00.000Z" },
      ],
    });
    const difficulty = {
      reasoningComplexity: "low" as const,
      codingComplexity: "low" as const,
      researchComplexity: "low" as const,
      contextRequirements: "standard" as const,
      expectedInputTokens: 100,
      expectedOutputTokens: 100,
      risk: "low" as const,
    };
    // Extra account HAS a credential; the base openrouter account does NOT.
    const extraAccount = system.providers.find((p) => p.providerId === "openrouter_extra_1")!.getAccount();
    const primary = system.router.fallbackRoutes(
      { providerId: "openrouter_extra_1", providerKind: "openrouter", accountResourceId: extraAccount.accountResourceId, modelId: "openrouter-model", reason: "r", estimatedInputTokens: 100, estimatedOutputTokens: 100, estimatedLatencyMs: 100, estimatedCostUsd: 0, fallbackModelIds: [] },
      difficulty,
    );
    assert.ok(
      !primary.some((r) => r.providerId === "openrouter"),
      "الحساب الأساسي بلا مفتاح ليس خيارًا احتياطيًا عندما يكون الـ gate مفعّلًا",
    );
    const fallbackCandidates = system.router.buildResourcePlan(
      { taskId: "t3", objective: "x", priority: "normal", createdAt: "2026-08-02T00:00:00.000Z" },
      difficulty,
    );
    assert.ok(
      !fallbackCandidates.legalCandidates.some((r) => r.providerId === "openrouter"),
      "الحساب بلا مفتاح غير موجود في legalCandidates",
    );
  } finally {
    if (old === undefined) delete process.env[envName];
    else process.env[envName] = old;
  }
});

// ===========================================================================
// Google identity vs AI accounts — strict separation (B, C).
// ===========================================================================
test("identity: Google login never creates or alters AI accounts on the same root", async () => {
  const root = tmpRoot();
  const store = new MemorySecretStore();
  const client = new GoogleIdentityClient(root, {
    secretStore: store,
    openBrowser: () => {},
    loopback: fakeLoopback(),
    fetchImpl: fakeFetch({}),
  });
  const manager = new AiAccountManager(root, {});
  await withClientId("cid", "cs", async () => {
    await client.login();
  });
  assert.equal(manager.registrations.length, 0, "تسجيل دخول Google لا ينشئ أي حساب AI");
  assert.equal(OFFICIAL_AUTH_FACTS["google-identity"].kind, "oauth");
  assert.ok(!Object.keys(OFFICIAL_AUTH_FACTS).includes("google"), "لا يوجد مزوّد AI باسم google");
  const status = await client.currentStatus();
  const raw = JSON.stringify(status);
  assert.ok(!raw.includes("accessToken") && !raw.includes("refreshToken"), "status لا يحمل أي حقل توكن");
});

// ===========================================================================
// Session state machine (B): active / refreshable / expired.
// ===========================================================================
test("identity: session states active, refreshable, expired are honest", async () => {
  const root = tmpRoot();
  const store = new MemorySecretStore();
  const client = new GoogleIdentityClient(root, {
    secretStore: store,
    openBrowser: () => {},
    loopback: fakeLoopback(),
    fetchImpl: fakeFetch({}),
  });
  await withClientId("cid", "cs", async () => {
    await client.login();
  });

  // In-memory tokens → active.
  assert.equal((await client.currentStatus()).session, "active");

  // Fresh client, same store (refresh token persisted) → refreshable.
  const fresh = new GoogleIdentityClient(root, { secretStore: store, fetchImpl: fakeFetch({}) });
  assert.equal((await fresh.currentStatus()).session, "refreshable");

  // Fresh client with an EMPTY store: identity file exists, no tokens → expired.
  const empty = new GoogleIdentityClient(root, { secretStore: new MemorySecretStore(), fetchImpl: fakeFetch({}) });
  assert.equal((await empty.currentStatus()).session, "expired");

  // No identity at all → none.
  const bare = new GoogleIdentityClient(tmpRoot(), { secretStore: new MemorySecretStore() });
  assert.equal((await bare.currentStatus()).session, "none");
});

// ===========================================================================
// Malformed/invalid OAuth responses fail honestly (B).
// ===========================================================================
test("identity: malformed token response surfaces OAuthFlowError (no access_token)", async () => {
  const root = tmpRoot();
  const client = new GoogleIdentityClient(root, {
    secretStore: new MemorySecretStore(),
    openBrowser: () => {},
    loopback: fakeLoopback(),
    fetchImpl: fakeFetch({ token: { ok: true, status: 200, body: { refresh_token: "rt" } } }),
  });
  await withClientId("cid", "cs", async () => {
    await assert.rejects(() => client.login(), OAuthFlowError);
  });
});

// ===========================================================================
// Account views health classification (C): present→available, missing→unavailable,
// disabled→unavailable — regardless of credential.
// ===========================================================================
test("accounts: viewsForProvider classifies health without leaking values", async () => {
  const root = tmpRoot();
  const manager = new AiAccountManager(root, {});
  const envName = "GEMINI_API_KEY_EXTRA_31";
  const old = process.env[envName];
  process.env[envName] = "sk-view";
  const account = {
    accountResourceId: "acct_gemini",
    providerId: "gemini",
    accountIdentifier: "gemini-api",
    authenticationMethod: "api_key" as const,
    policyStatus: "UNKNOWN" as const,
    enabled: true,
    availableModels: ["gemini-2.5-flash"],
    quota: null,
    lastPolicyVerification: null,
  };
  try {
    await manager.register({ providerId: "gemini", accountIdentifier: "مفتاح ثانٍ", envName });
    // Default account: env name GEMINI_API_KEY (absent) → unavailable.
    let views = manager.viewsForProvider("gemini", account, null);
    assert.equal(views[0].health, "unavailable");
    assert.equal(views[0].credentialPresent, false);
    // Extra account: env present → available.
    const extra = views[1];
    assert.equal(extra.envName, envName);
    assert.equal(extra.credentialPresent, true);
    assert.equal(extra.health, "available");
    assert.equal(extra.pricingTier, "free_tier", "تصنيف gemini flash رسمي: FREE TIER");
    // Disabled → unavailable even with a credential.
    await manager.setEnabled(extra.accountResourceId, false);
    views = manager.viewsForProvider("gemini", account, null);
    assert.equal(views[1].enabled, false);
    assert.equal(views[1].health, "unavailable", "الحساب المعطّل unavailable حتى مع وجود مفتاح");
  } finally {
    if (old === undefined) delete process.env[envName];
    else process.env[envName] = old;
  }
});
