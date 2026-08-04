import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { createPhase1System, createPhase2System } from "../src/core/system.ts";
import { ModelRouter } from "../src/core/router.ts";
import { WorkflowExecutor } from "../src/core/executor.ts";
import { PolicyEngine } from "../src/core/policy.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { QuotaManager } from "../src/core/quotaManager.ts";
import { FileStateStore } from "../src/core/state.ts";
import { LocalTraceStore, redactSecrets } from "../src/core/tracing.ts";
import { AnthropicProvider } from "../src/providers/anthropic/anthropicProvider.ts";
import { OpenAIProvider } from "../src/providers/openai/openaiProvider.ts";
import { OpenRouterProvider } from "../src/providers/openrouter/openrouterProvider.ts";
import { LocalOllamaProvider } from "../src/providers/local/ollamaProvider.ts";
import { getAnthropicModelConfigs } from "../src/providers/anthropic/anthropicModels.ts";
import { getOpenAIModelConfigs } from "../src/providers/openai/openaiModels.ts";
import { getOpenRouterModelConfigs } from "../src/providers/openrouter/openrouterModels.ts";
import { getOllamaModelConfigs } from "../src/providers/local/ollamaModels.ts";
import { createAnthropicProvider, createAnthropicPolicy } from "../src/providers/anthropic/anthropicFactory.ts";
import { createOpenAIProvider, createOpenAIPolicy } from "../src/providers/openai/openaiFactory.ts";
import { createOpenRouterProvider, createOpenRouterPolicy } from "../src/providers/openrouter/openrouterFactory.ts";
import { createOllamaProvider, createOllamaPolicy } from "../src/providers/local/ollamaFactory.ts";
import { nowIso } from "../src/core/ids.ts";
import type { AccountResource, DifficultyProfile, MissionBrief, ProviderPolicy, QuotaSnapshot, WorkflowPlan } from "../src/core/types.ts";
import type { CompletionRequest, ProviderAdapter, ProviderExecutionResult } from "../src/providers/types.ts";

const FAKE_ANTHROPIC_KEY = "sk-ant-api03-fake-key-for-offline-tests-only-1234567890";
const FAKE_OPENAI_KEY = "sk-fake-key-for-offline-tests-only-1234567890";
const FAKE_OPENROUTER_KEY = "sk-or-v1-fake-key-for-offline-tests-only-1234567890";

const ANTHROPIC_MODELS = getAnthropicModelConfigs().map((m) => m.modelId);
const OPENAI_MODELS = getOpenAIModelConfigs().map((m) => m.modelId);
const OPENROUTER_MODELS = getOpenRouterModelConfigs().map((m) => m.modelId);
const OLLAMA_MODELS = getOllamaModelConfigs().map((m) => m.modelId);

type FetchCall = { url: string; init?: RequestInit };

function okResponse(data: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), { status, headers: headers ?? { "content-type": "application/json" } });
}

function httpError(status: number, body: unknown): Error & { status: number; body: unknown } {
  const error = new Error(`HTTP ${status}`) as Error & { status: number; body: unknown };
  error.status = status;
  error.body = body;
  return error;
}

function makeAccount(providerId: string, overrides?: Partial<AccountResource>): AccountResource {
  return {
    accountResourceId: `acct_${providerId}_test`,
    providerId,
    accountIdentifier: `${providerId}-test`,
    authenticationMethod: "api_key",
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: [],
    quota: null,
    lastPolicyVerification: null,
    ...overrides,
  };
}

function quotaFor(providerId: string, accountResourceId: string): QuotaSnapshot {
  return {
    quotaSnapshotId: `quota_${accountResourceId}`,
    providerId,
    accountResourceId,
    capturedAt: nowIso(),
    rpmLimit: 60,
    tpmLimit: 120_000,
    rpdLimit: 1000,
    rpmRemaining: 60,
    tpmRemaining: 120_000,
    rpdRemaining: 1000,
    creditsRemaining: null,
    resetAt: new Date(Date.now() + 86_400_000).toISOString(),
    source: "manual",
    confidence: "high",
  };
}

function run(provider: ProviderAdapter, overrides?: Partial<CompletionRequest>): Promise<ProviderExecutionResult> {
  return Promise.resolve(provider.execute({
    taskId: "t",
    nodeId: "n",
    modelId: overrides?.modelId ?? provider.listModels()[0]?.modelId ?? "model",
    inputTokens: 100,
    outputTokens: 20,
    prompt: "Say hello",
    ...overrides,
  }));
}

function captureFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

// ===========================================================================
// A. Anthropic — authentication
// ===========================================================================
describe("Phase 2.9 — Anthropic authentication", () => {
  it("A1. missing key: execute returns AUTH_ERROR without any network call", async () => {
    const calls: FetchCall[] = [];
    const provider = new AnthropicProvider("anthropic", null, makeAccount("anthropic"), ANTHROPIC_MODELS,
      (async () => { calls.push({ url: "unexpected" }); throw new Error("should not be called"); }) as typeof fetch);
    const result = await run(provider);
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "AUTH_ERROR");
    assert.equal(result.finishReason, "error");
    assert.equal(calls.length, 0, "no fetch call without a key");
    assert.ok(!JSON.stringify(result).includes(FAKE_ANTHROPIC_KEY));
  });

  it("A2. factory treats empty/whitespace key as missing", () => {
    const old = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "   ";
    try {
      const provider = createAnthropicProvider("anthropic-empty");
      return run(provider).then((result) => {
        assert.equal(result.error?.code, "AUTH_ERROR");
      });
    } finally {
      if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = old;
    }
  });

  it("A3. factory never stores or prints the key", () => {
    const old = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = FAKE_ANTHROPIC_KEY;
    try {
      const provider = createAnthropicProvider("anthropic-keyed");
      assert.ok(!JSON.stringify(provider.getAccount()).includes(FAKE_ANTHROPIC_KEY));
      assert.equal(provider.getAccount().authenticationMethod, "api_key");
    } finally {
      if (old === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = old;
    }
  });

  it("A4. disabled account: POLICY_BLOCK without network", async () => {
    const calls: FetchCall[] = [];
    const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY,
      makeAccount("anthropic", { enabled: false }), ANTHROPIC_MODELS,
      (async () => { calls.push({ url: "unexpected" }); throw new Error("should not be called"); }) as typeof fetch);
    const result = await run(provider);
    assert.equal(result.error?.code, "POLICY_BLOCK");
    assert.equal(calls.length, 0);
  });
});

// ===========================================================================
// B. Anthropic — request format + response mapping
// ===========================================================================
describe("Phase 2.9 — Anthropic request/response mapping", () => {
  it("B1. sends Messages API shape: URL, x-api-key, anthropic-version, system, max_tokens", async () => {
    const { fetchImpl, calls } = captureFetch(async () => okResponse({
      content: [{ type: "text", text: "hello claude" }],
      usage: { input_tokens: 10, output_tokens: 5 },
      stop_reason: "end_turn",
    }));
    const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS, fetchImpl);

    const result = await run(provider, { systemPrompt: "be concise", temperature: 0.4, maxTokens: 250 });

    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/v1/messages"));
    const headers = calls[0].init?.headers as Record<string, string>;
    assert.equal(headers["x-api-key"], FAKE_ANTHROPIC_KEY);
    assert.equal(headers["anthropic-version"], "2023-06-01");
    const body = JSON.parse(calls[0].init?.body as string) as Record<string, unknown>;
    assert.equal(body.model, ANTHROPIC_MODELS[0]);
    assert.equal(body.max_tokens, 250);
    assert.equal(body.system, "be concise");
    assert.equal(body.temperature, 0.4);
    const messages = body.messages as Array<{ role: string; content: string }>;
    assert.equal(messages[0].role, "user");
    assert.equal(messages[0].content, "Say hello");

    assert.equal(result.success, true);
    assert.equal(result.content, "hello claude");
    assert.equal(result.finishReason, "stop");
    assert.equal(result.usage.inputTokens, 10);
    assert.equal(result.usage.outputTokens, 5);
    assert.equal(result.usage.totalTokens, 15);
    assert.equal(result.usage.source, "PROVIDER_REPORTED");
  });

  it("B2. default max_tokens is 1024 when not provided", async () => {
    const { fetchImpl, calls } = captureFetch(async () => okResponse({
      content: [{ type: "text", text: "ok" }],
      usage: { input_tokens: 1, output_tokens: 1 },
      stop_reason: "end_turn",
    }));
    const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS, fetchImpl);
    await run(provider);
    const body = JSON.parse(calls[0].init?.body as string) as Record<string, unknown>;
    assert.equal(body.max_tokens, 1024);
  });

  it("B3. cache tokens are summed into usage.cachedTokens", async () => {
    const { fetchImpl } = captureFetch(async () => okResponse({
      content: [{ type: "text", text: "ok" }],
      usage: { input_tokens: 100, output_tokens: 25, cache_creation_input_tokens: 40, cache_read_input_tokens: 60 },
      stop_reason: "end_turn",
    }));
    const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS, fetchImpl);
    const result = await run(provider);
    assert.equal(result.usage.cachedTokens, 100);
    assert.equal(result.usage.totalTokens, 125);
  });

  it("B4. stop_reason mapping: max_tokens→length, tool_use→tool_calls, stop_sequence→stop", async () => {
    for (const [stopReason, expected] of [["max_tokens", "length"], ["tool_use", "tool_calls"], ["stop_sequence", "stop"]] as const) {
      const { fetchImpl } = captureFetch(async () => okResponse({
        content: [{ type: "text", text: "x" }],
        usage: { input_tokens: 1, output_tokens: 1 },
        stop_reason: stopReason,
      }));
      const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS, fetchImpl);
      const result = await run(provider);
      assert.equal(result.finishReason, expected, `stop_reason ${stopReason}`);
    }
  });
});

// ===========================================================================
// C. Anthropic — error classification (status-first) + redaction
// ===========================================================================
describe("Phase 2.9 — Anthropic error classification", () => {
  it("C1. HTTP status precedence: 401→AUTH, 403→AUTH, 404→MODEL_UNAVAILABLE, 408→TIMEOUT, 500→PROVIDER_ERROR, 529→PROVIDER_ERROR, 400→INVALID_REQUEST", async () => {
    const cases: Array<[number, string, string]> = [
      [401, { error: { type: "authentication_error", message: "invalid x-api-key" } }, "AUTH_ERROR"],
      [403, { error: { type: "permission_error", message: "forbidden" } }, "AUTH_ERROR"],
      [404, { error: { type: "not_found_error", message: "model not found" } }, "MODEL_UNAVAILABLE"],
      [408, { error: { type: "timeout", message: "slow" } }, "TIMEOUT"],
      [500, { error: { type: "api_error", message: "boom" } }, "PROVIDER_ERROR"],
      [529, { error: { type: "overloaded_error", message: "overloaded" } }, "PROVIDER_ERROR"],
      [400, { error: { type: "invalid_request_error", message: "bad body" } }, "INVALID_REQUEST"],
    ] as Array<[number, { error: Record<string, string> }, string]>;
    for (const [status, body, expected] of cases) {
      const { fetchImpl } = captureFetch(async () => okResponse(body, status));
      const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS, fetchImpl);
      const result = await run(provider);
      assert.equal(result.success, false);
      assert.equal(result.error?.code, expected, `status ${status}`);
    }
  });

  it("C2. 429 with quota wording → QUOTA_EXHAUSTED; plain 429 → RATE_LIMIT", async () => {
    for (const [body, expected] of [
      [{ error: { type: "rate_limit_error", message: "you have been rate limited because of too many requests" } }, "RATE_LIMIT"],
      [{ error: { type: "rate_limit_error", message: "insufficient_quota: you are using too many tokens" } }, "QUOTA_EXHAUSTED"],
    ] as Array<[Record<string, unknown>, string]>) {
      const { fetchImpl } = captureFetch(async () => okResponse(body, 429));
      const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS, fetchImpl);
      const result = await run(provider);
      assert.equal(result.error?.code, expected, `body ${JSON.stringify(body)}`);
    }
  });

  it("C3. message-only classification: context_length→CONTEXT_TOO_LARGE, network→NETWORK_ERROR, malformed→MALFORMED_RESPONSE, unknown→UNKNOWN_ERROR", () => {
    const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS);
    const cases: Array<[unknown, string]> = [
      [new Error("This request is invalid because context_length is too long"), "CONTEXT_TOO_LARGE"],
      [new TypeError("fetch failed"), "NETWORK_ERROR"],
      [new Error("ECONNREFUSED localhost:11434"), "NETWORK_ERROR"],
      [new Error("malformed response body"), "MALFORMED_RESPONSE"],
      [new Error("weird upstream thing"), "UNKNOWN_ERROR"],
      [httpError(429, { error: { type: "rate_limit_error", message: "rate limit" } }), "RATE_LIMIT"],
      [httpError(429, { error: { type: "rate_limit_error", message: "billing insufficient" } }), "QUOTA_EXHAUSTED"],
      [httpError(400, { error: { type: "invalid_request_error", message: "context_length exceeded" } }), "CONTEXT_TOO_LARGE"],
    ];
    for (const [error, expected] of cases) {
      assert.equal(provider.classifyError(error), expected, `error ${String(error)}`);
    }
  });

  it("C4. secrets are redacted from provider error output", async () => {
    const { fetchImpl } = captureFetch(async () => okResponse(
      { error: { type: "api_error", message: `upstream leaked ${FAKE_ANTHROPIC_KEY} in the message` } }, 500));
    const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS, fetchImpl);
    const result = await run(provider);
    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes(FAKE_ANTHROPIC_KEY));
    assert.ok(serialized.includes("[REDACTED]"), "redaction marker expected");
    assert.equal(redactSecrets(JSON.stringify(result)).includes(FAKE_ANTHROPIC_KEY), false);
  });
});

// ===========================================================================
// D. Anthropic — rate-limit headers, countTokens, health, quota
// ===========================================================================
describe("Phase 2.9 — Anthropic headers/countTokens/health/quota", () => {
  it("D1. anthropic-ratelimit headers are collected into metadata.rateLimitHeaders", async () => {
    const { fetchImpl } = captureFetch(async () => okResponse({
      content: [{ type: "text", text: "ok" }],
      usage: { input_tokens: 1, output_tokens: 1 },
      stop_reason: "end_turn",
    }, 200, {
      "anthropic-ratelimit-requests-remaining": "48",
      "anthropic-ratelimit-tokens-remaining": "55000",
      "x-custom": "ignored",
    }));
    const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS, fetchImpl);
    const result = await run(provider);
    const headers = result.metadata?.rateLimitHeaders as Record<string, string>;
    assert.ok(headers);
    assert.equal(headers["anthropic-ratelimit-requests-remaining"], "48");
    assert.equal(headers["anthropic-ratelimit-tokens-remaining"], "55000");
    assert.ok(!("x-custom" in headers));
  });

  it("D2. countTokens uses /messages/count_tokens → PROVIDER_REPORTED; falls back to ESTIMATED on failure", async () => {
    const { fetchImpl } = captureFetch(async () => okResponse({ input_tokens: 42 }));
    const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS, fetchImpl);
    const ok = await provider.countTokens("some text");
    assert.equal(ok.totalTokens, 42);
    assert.equal(ok.source, "PROVIDER_REPORTED");

    const failing = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS,
      captureFetch(async () => okResponse({ error: { type: "api_error", message: "boom" } }, 500)).fetchImpl);
    const fallback = await failing.countTokens("some text");
    assert.equal(fallback.source, "ESTIMATED");
    assert.ok(fallback.totalTokens > 0);
  });

  it("D3. countTokens without a key is ESTIMATED (never network)", async () => {
    const calls: FetchCall[] = [];
    const provider = new AnthropicProvider("anthropic", null, makeAccount("anthropic"), ANTHROPIC_MODELS,
      (async () => { calls.push({ url: "unexpected" }); return okResponse({}); }) as typeof fetch);
    const result = await provider.countTokens("hello");
    assert.equal(result.source, "ESTIMATED");
    assert.equal(calls.length, 0);
  });

  it("D4. healthCheck: keyless→UNAVAILABLE; keyed→AVAILABLE without network; optInRealRequest performs a real ping", async () => {
    const provider = new AnthropicProvider("anthropic", null, makeAccount("anthropic"), ANTHROPIC_MODELS);
    assert.equal((await provider.healthCheck()).status, "UNAVAILABLE");

    const { fetchImpl, calls } = captureFetch(async () => okResponse({ input_tokens: 3 }));
    const keyed = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS, fetchImpl);
    const keyOnly = await keyed.healthCheck();
    assert.equal(keyOnly.status, "AVAILABLE");
    assert.equal(calls.length, 0, "key-only check must not hit network");

    const real = await keyed.healthCheck(true);
    assert.equal(real.status, "AVAILABLE");
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/messages/count_tokens"));
  });

  it("D5. optIn real health failure → UNAVAILABLE with redacted reason", async () => {
    const provider = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS,
      captureFetch(async () => okResponse({ error: { type: "authentication_error", message: `bad key ${FAKE_ANTHROPIC_KEY}` } }, 401)).fetchImpl);
    const health = await provider.healthCheck(true);
    assert.equal(health.status, "UNAVAILABLE");
    assert.ok(!health.reason!.includes(FAKE_ANTHROPIC_KEY));
  });

  it("D6. getQuota is UNKNOWN without key or account quota; passthrough with account quota", () => {
    const noKey = new AnthropicProvider("anthropic", null, makeAccount("anthropic"), ANTHROPIC_MODELS);
    const q1 = noKey.getQuota();
    assert.equal(q1.source, "UNKNOWN");
    assert.equal(q1.remaining, undefined);

    const noQuota = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS);
    assert.equal(noQuota.getQuota().source, "UNKNOWN");

    const quota = quotaFor("anthropic", "acct_anthropic_test");
    const withQuota = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY,
      makeAccount("anthropic", { quota }), ANTHROPIC_MODELS);
    const q = withQuota.getQuota();
    assert.equal(q.remaining, 120_000);
    assert.equal(q.limit, 120_000);
    assert.equal(q.unit, "tokens");
  });
});

// ===========================================================================
// E. OpenAI — authentication + request format
// ===========================================================================
describe("Phase 2.9 — OpenAI authentication/request format", () => {
  it("E1. missing key: AUTH_ERROR without network; empty env key treated as missing", async () => {
    const calls: FetchCall[] = [];
    const provider = new OpenAIProvider("openai", null, makeAccount("openai"), OPENAI_MODELS,
      (async () => { calls.push({ url: "unexpected" }); throw new Error("should not be called"); }) as typeof fetch);
    const result = await run(provider);
    assert.equal(result.error?.code, "AUTH_ERROR");
    assert.equal(calls.length, 0);

    const old = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "   ";
    try {
      const fromFactory = createOpenAIProvider("openai-empty");
      const r2 = await run(fromFactory);
      assert.equal(r2.error?.code, "AUTH_ERROR");
    } finally {
      if (old === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = old;
    }
  });

  it("E2. standard model request: Bearer auth, temperature + max_tokens, system role preserved", async () => {
    const { fetchImpl, calls } = captureFetch(async () => okResponse({
      choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 9, completion_tokens: 7, total_tokens: 16 },
    }));
    const provider = new OpenAIProvider("openai", FAKE_OPENAI_KEY, makeAccount("openai"), OPENAI_MODELS, fetchImpl);
    const result = await run(provider, { modelId: "gpt-4o", systemPrompt: "be brief", temperature: 0.2, maxTokens: 300 });

    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/chat/completions"));
    const headers = calls[0].init?.headers as Record<string, string>;
    assert.equal(headers["authorization"], `Bearer ${FAKE_OPENAI_KEY}`);
    const body = JSON.parse(calls[0].init?.body as string) as Record<string, unknown>;
    assert.equal(body.model, "gpt-4o");
    assert.equal(body.max_tokens, 300);
    assert.equal(body.temperature, 0.2);
    const messages = body.messages as Array<{ role: string; content: string }>;
    assert.equal(messages[0].role, "system");
    assert.equal(messages[1].content, "Say hello");

    assert.equal(result.success, true);
    assert.equal(result.content, "hi");
    assert.equal(result.finishReason, "stop");
    assert.equal(result.usage.inputTokens, 9);
    assert.equal(result.usage.totalTokens, 16);
    assert.equal(result.usage.source, "PROVIDER_REPORTED");
  });

  it("E3. reasoning model (o1/o3): max_completion_tokens, no temperature, no system role; system folded into user", async () => {
    for (const modelId of ["o1", "o3-mini"]) {
      const { fetchImpl, calls } = captureFetch(async () => okResponse({
        choices: [{ message: { role: "assistant", content: "thought" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8, completion_tokens_details: { reasoning_tokens: 2 } },
      }));
      const provider = new OpenAIProvider("openai", FAKE_OPENAI_KEY, makeAccount("openai"), OPENAI_MODELS, fetchImpl);
      const result = await run(provider, { modelId, systemPrompt: "be brief", temperature: 0.9, maxTokens: 500 });

      const body = JSON.parse(calls[0].init?.body as string) as Record<string, unknown>;
      assert.equal(body.model, modelId);
      assert.equal(body.max_completion_tokens, 500);
      assert.equal(body.max_tokens, undefined, "reasoning models must not use max_tokens");
      assert.equal(body.temperature, undefined, "reasoning models must not use temperature");
      const messages = body.messages as Array<{ role: string; content: string }>;
      assert.equal(messages.filter((m) => m.role === "system").length, 0);
      assert.ok(messages[0].content.startsWith("[System Instruction]"), "system folded into user message");

      assert.equal(result.success, true);
      assert.equal(result.usage.reasoningTokens, 2);
    }
  });

  it("E4. finish_reason mapping: content_filter and tool_calls preserved", async () => {
    for (const [reason, expected] of [["content_filter", "content_filter"], ["tool_calls", "tool_calls"], ["length", "length"]] as const) {
      const { fetchImpl } = captureFetch(async () => okResponse({
        choices: [{ message: { role: "assistant", content: "x" }, finish_reason: reason }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
      const provider = new OpenAIProvider("openai", FAKE_OPENAI_KEY, makeAccount("openai"), OPENAI_MODELS, fetchImpl);
      const result = await run(provider);
      assert.equal(result.finishReason, expected, `finish_reason ${reason}`);
    }
  });

  it("E5. disabled account: POLICY_BLOCK without network", async () => {
    const calls: FetchCall[] = [];
    const provider = new OpenAIProvider("openai", FAKE_OPENAI_KEY, makeAccount("openai", { enabled: false }), OPENAI_MODELS,
      (async () => { calls.push({ url: "unexpected" }); throw new Error("should not be called"); }) as typeof fetch);
    const result = await run(provider);
    assert.equal(result.error?.code, "POLICY_BLOCK");
    assert.equal(calls.length, 0);
  });
});

// ===========================================================================
// F. OpenAI — error classification + redaction + health + quota
// ===========================================================================
describe("Phase 2.9 — OpenAI error classification/health/quota", () => {
  it("F1. status-first classification incl. 400 context vs invalid request and 429 quota vs rate", async () => {
    const cases: Array<[number, Record<string, unknown>, string]> = [
      [401, { error: { message: "Incorrect API key provided" } }, "AUTH_ERROR"],
      [403, { error: { message: "permission denied" } }, "AUTH_ERROR"],
      [404, { error: { message: "The model does not exist" } }, "MODEL_UNAVAILABLE"],
      [408, { error: { message: "timeout" } }, "TIMEOUT"],
      [500, { error: { message: "Internal Server Error" } }, "PROVIDER_ERROR"],
      [400, { error: { message: "This model's maximum context length is 128000 tokens" } }, "CONTEXT_TOO_LARGE"],
      [400, { error: { message: "bad request" } }, "INVALID_REQUEST"],
      [429, { error: { message: "You exceeded your current quota" } }, "QUOTA_EXHAUSTED"],
      [429, { error: { message: "Rate limit reached" } }, "RATE_LIMIT"],
    ];
    for (const [status, body, expected] of cases) {
      const { fetchImpl } = captureFetch(async () => okResponse(body, status));
      const provider = new OpenAIProvider("openai", FAKE_OPENAI_KEY, makeAccount("openai"), OPENAI_MODELS, fetchImpl);
      const result = await run(provider);
      assert.equal(result.success, false);
      assert.equal(result.error?.code, expected, `status ${status} body ${JSON.stringify(body)}`);
    }
  });

  it("F2. secrets redacted from error output", async () => {
    const { fetchImpl } = captureFetch(async () => okResponse(
      { error: { message: `auth failed with key ${FAKE_OPENAI_KEY}` } }, 401));
    const provider = new OpenAIProvider("openai", FAKE_OPENAI_KEY, makeAccount("openai"), OPENAI_MODELS, fetchImpl);
    const result = await run(provider);
    assert.ok(!JSON.stringify(result).includes(FAKE_OPENAI_KEY));
  });

  it("F3. countTokens is always ESTIMATED (no public count endpoint)", async () => {
    const calls: FetchCall[] = [];
    const provider = new OpenAIProvider("openai", FAKE_OPENAI_KEY, makeAccount("openai"), OPENAI_MODELS,
      (async () => { calls.push({ url: "unexpected" }); return okResponse({}); }) as typeof fetch);
    const result = await provider.countTokens("hello world");
    assert.equal(result.source, "ESTIMATED");
    assert.ok(result.totalTokens > 0);
    assert.equal(calls.length, 0);
  });

  it("F4. healthCheck: keyless→UNAVAILABLE; keyed→AVAILABLE offline; optInRealRequest pings /chat/completions with max_tokens 1", async () => {
    const keyless = new OpenAIProvider("openai", null, makeAccount("openai"), OPENAI_MODELS);
    assert.equal((await keyless.healthCheck()).status, "UNAVAILABLE");

    const { fetchImpl, calls } = captureFetch(async () => okResponse({
      choices: [{ message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
    const keyed = new OpenAIProvider("openai", FAKE_OPENAI_KEY, makeAccount("openai"), OPENAI_MODELS, fetchImpl);
    assert.equal((await keyed.healthCheck()).status, "AVAILABLE");
    assert.equal(calls.length, 0);

    const real = await keyed.healthCheck(true);
    assert.equal(real.status, "AVAILABLE");
    assert.equal(calls.length, 1);
    const body = JSON.parse(calls[0].init?.body as string) as Record<string, unknown>;
    assert.equal(body.model, "gpt-4o", "health ping uses the provider's first model");
    assert.equal(body.max_tokens, 1);
  });

  it("F5. getQuota UNKNOWN semantics (never fabricated)", () => {
    const provider = new OpenAIProvider("openai", FAKE_OPENAI_KEY, makeAccount("openai"), OPENAI_MODELS);
    const q = provider.getQuota();
    assert.equal(q.source, "UNKNOWN");
    assert.equal(q.confidence, "unknown");
    assert.equal(q.remaining, undefined);
    assert.equal(q.limit, undefined);
  });
});

// ===========================================================================
// G. OpenRouter — auth, request format, balance, quota
// ===========================================================================
describe("Phase 2.9 — OpenRouter", () => {
  it("G1. missing key: AUTH_ERROR without network; factory never stores key", async () => {
    const calls: FetchCall[] = [];
    const provider = new OpenRouterProvider("openrouter", null, makeAccount("openrouter"), OPENROUTER_MODELS,
      (async () => { calls.push({ url: "unexpected" }); throw new Error("should not be called"); }) as typeof fetch);
    const result = await run(provider);
    assert.equal(result.error?.code, "AUTH_ERROR");
    assert.equal(calls.length, 0);

    const old = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = FAKE_OPENROUTER_KEY;
    try {
      const fromFactory = createOpenRouterProvider("openrouter-keyed");
      assert.ok(!JSON.stringify(fromFactory.getAccount()).includes(FAKE_OPENROUTER_KEY));
    } finally {
      if (old === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = old;
    }
  });

  it("G2. sends Bearer auth + model id with vendor prefix to /chat/completions", async () => {
    const { fetchImpl, calls } = captureFetch(async () => okResponse({
      choices: [{ message: { role: "assistant", content: "aggregated" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    }));
    const provider = new OpenRouterProvider("openrouter", FAKE_OPENROUTER_KEY, makeAccount("openrouter"), OPENROUTER_MODELS, fetchImpl);
    const result = await run(provider, { modelId: "anthropic/claude-3.5-sonnet", systemPrompt: "be brief" });

    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/chat/completions"));
    const headers = calls[0].init?.headers as Record<string, string>;
    assert.equal(headers["authorization"], `Bearer ${FAKE_OPENROUTER_KEY}`);
    const body = JSON.parse(calls[0].init?.body as string) as Record<string, unknown>;
    assert.equal(body.model, "anthropic/claude-3.5-sonnet");
    assert.equal((body.messages as Array<{ role: string }>)[0].role, "system");

    assert.equal(result.success, true);
    assert.equal(result.content, "aggregated");
  });

  it("G3. 402 → QUOTA_EXHAUSTED (pay-as-you-go semantics)", async () => {
    const { fetchImpl } = captureFetch(async () => okResponse({ error: { message: "Insufficient credits" } }, 402));
    const provider = new OpenRouterProvider("openrouter", FAKE_OPENROUTER_KEY, makeAccount("openrouter"), OPENROUTER_MODELS, fetchImpl);
    const result = await run(provider);
    assert.equal(result.error?.code, "QUOTA_EXHAUSTED");
  });

  it("G4. refreshKeyInfo: success → getQuota PROVIDER_REPORTED credits; failure → null without throw", async () => {
    const { fetchImpl, calls } = captureFetch(async () => okResponse({ data: { credits: 12.5, limit: 50, usage: 37.5 } }));
    const provider = new OpenRouterProvider("openrouter", FAKE_OPENROUTER_KEY, makeAccount("openrouter"), OPENROUTER_MODELS, fetchImpl);
    const info = await provider.refreshKeyInfo();
    assert.ok(info);
    assert.equal(info.credits, 12.5);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/key"));

    const q = provider.getQuota();
    assert.equal(q.source, "PROVIDER_REPORTED");
    assert.equal(q.unit, "usd");
    assert.equal(q.remaining, 12.5);
    assert.equal(q.limit, 50);

    const failing = new OpenRouterProvider("openrouter", FAKE_OPENROUTER_KEY, makeAccount("openrouter"), OPENROUTER_MODELS,
      captureFetch(async () => okResponse({ error: { message: "unauthorized" } }, 401)).fetchImpl);
    const bad = await failing.refreshKeyInfo();
    assert.equal(bad, null);
    assert.equal(failing.getQuota().source, "UNKNOWN");
  });

  it("G5. refreshKeyInfo without key returns null; healthCheck optInRealRequest uses /key", async () => {
    const keyless = new OpenRouterProvider("openrouter", null, makeAccount("openrouter"), OPENROUTER_MODELS);
    assert.equal(await keyless.refreshKeyInfo(), null);
    assert.equal((await keyless.healthCheck()).status, "UNAVAILABLE");

    const { fetchImpl, calls } = captureFetch(async () => okResponse({ data: { credits: 0, limit: 10, usage: 10 } }));
    const provider = new OpenRouterProvider("openrouter", FAKE_OPENROUTER_KEY, makeAccount("openrouter"), OPENROUTER_MODELS, fetchImpl);
    const health = await provider.healthCheck(true);
    assert.equal(health.status, "DEGRADED", "zero credits must be DEGRADED, not AVAILABLE");
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/key"));
  });

  it("G6. provider error messages are redacted", async () => {
    const { fetchImpl } = captureFetch(async () => okResponse(
      { error: { message: `gateway error with ${FAKE_OPENROUTER_KEY}` } }, 500));
    const provider = new OpenRouterProvider("openrouter", FAKE_OPENROUTER_KEY, makeAccount("openrouter"), OPENROUTER_MODELS, fetchImpl);
    const result = await run(provider);
    assert.ok(!JSON.stringify(result).includes(FAKE_OPENROUTER_KEY));
  });
});

// ===========================================================================
// H. Ollama (local) — no key required, local semantics
// ===========================================================================
describe("Phase 2.9 — Local Ollama", () => {
  it("H1. no API key required: executes successfully against local endpoint without Authorization header", async () => {
    const { fetchImpl, calls } = captureFetch(async () => okResponse({
      choices: [{ message: { role: "assistant", content: "local answer" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 8, completion_tokens: 6, total_tokens: 14 },
    }));
    const provider = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), OLLAMA_MODELS, fetchImpl);
    const result = await run(provider, { modelId: "llama3.2:8b" });

    assert.equal(result.success, true);
    assert.equal(result.content, "local answer");
    assert.equal(result.usage.source, "PROVIDER_REPORTED");
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.startsWith("http://localhost:11434/v1/chat/completions"));
    const headers = calls[0].init?.headers as Record<string, string>;
    assert.ok(!headers || !("authorization" in headers), "local provider must not send auth headers");
  });

  it("H2. unreachable daemon → NETWORK_ERROR execution and UNAVAILABLE health", async () => {
    const fetchImpl = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    const provider = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), OLLAMA_MODELS, fetchImpl);
    const result = await run(provider);
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "NETWORK_ERROR");

    const health = await provider.healthCheck(true);
    assert.equal(health.status, "UNAVAILABLE");
    assert.ok(health.reason!.includes("Ollama"), "reason should explain the local daemon");
  });

  it("H3. keyless healthCheck default is AVAILABLE without network; optInRealRequest pings /models", async () => {
    const { fetchImpl, calls } = captureFetch(async () => okResponse({ models: [{ name: "llama3.2" }] }));
    const provider = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), OLLAMA_MODELS, fetchImpl);
    assert.equal((await provider.healthCheck()).status, "AVAILABLE");
    assert.equal(calls.length, 0);

    const real = await provider.healthCheck(true);
    assert.equal(real.status, "AVAILABLE");
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/models"));
  });

  it("H4. 404 model not found → MODEL_UNAVAILABLE", async () => {
    const { fetchImpl } = captureFetch(async () => okResponse({ error: "model 'x' not found" }, 404));
    const provider = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), OLLAMA_MODELS, fetchImpl);
    const result = await run(provider, { modelId: "llama3.2:8b" });
    assert.equal(result.error?.code, "MODEL_UNAVAILABLE");
  });

  it("H5. quota stays UNKNOWN; disabled account → POLICY_BLOCK; countTokens ESTIMATED", async () => {
    const provider = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), OLLAMA_MODELS);
    assert.equal(provider.getQuota().source, "UNKNOWN");

    const disabled = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local", enabled: false }), OLLAMA_MODELS);
    const result = await run(disabled);
    assert.equal(result.error?.code, "POLICY_BLOCK");

    const counted = await provider.countTokens("some text");
    assert.equal(counted.source, "ESTIMATED");
  });

  it("H6. local model catalog is free (zero cost) and flagged as local kind", () => {
    const provider = createOllamaProvider("local");
    const models = provider.listModels();
    assert.ok(models.length >= 4);
    for (const model of models) {
      assert.equal(model.inputCostPerMillion, 0);
      assert.equal(model.outputCostPerMillion, 0);
      assert.equal(model.providerKind, "local");
    }
  });
});

// ===========================================================================
// I. createPhase2System wiring + registry
// ===========================================================================
describe("Phase 2.9 — System wiring", () => {
  it("I1. createPhase2System registers all four real providers with model catalogs", () => {
    const system = createPhase2System();
    assert.equal(system.providers.length, 14);
    assert.equal(system.providerRegistry.size, 14);
    for (const id of ["anthropic", "openai", "openrouter", "local"]) {
      assert.equal(system.providerRegistry.has(id), true, `${id} registered`);
    }
    assert.equal(system.modelRegistry.findByProvider("anthropic").length, 3);
    assert.equal(system.modelRegistry.findByProvider("openai").length, 4);
    assert.equal(system.modelRegistry.findByProvider("openrouter").length, 4);
    assert.equal(system.modelRegistry.findByProvider("local").length, 4);
    assert.equal(system.modelRegistry.findByProvider("gemini").length, 3);

    assert.equal(system.modelRegistry.findById("claude-3-5-sonnet")?.providerId, "anthropic");
    assert.equal(system.modelRegistry.findById("gpt-4o")?.providerId, "openai");
    assert.equal(system.modelRegistry.findById("deepseek/deepseek-r1")?.providerId, "openrouter");
    assert.equal(system.modelRegistry.findById("llama3.2:8b")?.providerId, "local");
  });

  it("I2. accounts and credential refs are registered; local has no credential", () => {
    const system = createPhase2System();
    for (const id of ["acct_anthropic", "acct_openai", "acct_openrouter", "acct_local"]) {
      const account = system.accountRegistry.get(id);
      assert.ok(account, `${id} present`);
      assert.equal(account.enabled, true);
    }
    assert.equal(system.accountRegistry.getCredentialRef("acct_anthropic")?.secretName, "ANTHROPIC_API_KEY");
    assert.equal(system.accountRegistry.getCredentialRef("acct_openai")?.secretName, "OPENAI_API_KEY");
    assert.equal(system.accountRegistry.getCredentialRef("acct_openrouter")?.secretName, "OPENROUTER_API_KEY");
    assert.equal(system.accountRegistry.getCredentialRef("acct_local"), undefined, "local needs no credential");
    assert.equal(system.accountRegistry.get("acct_local")!.authenticationMethod, "local");
  });

  it("I3. new provider policies are UNKNOWN with reviewRequiredBeforeUse, gating routing", () => {
    const system = createPhase2System();
    for (const id of ["anthropic", "openai", "openrouter", "local"]) {
      const policy = system.policyEngine.getPolicy(id);
      assert.ok(policy, `${id} policy present`);
      assert.equal(policy.policyStatus, "UNKNOWN");
      assert.equal(policy.reviewRequiredBeforeUse, true);
    }
    assert.equal(system.policyEngine.getPolicy("local")!.apiKeyUsage, "PROHIBITED");

    const plan = system.router.buildResourcePlan(mission(), fixedDifficulty());
    assert.ok(plan.selected, "mocks still route");
    assert.ok(plan.blockedReasons.some((r) => r.includes("anthropic")), "anthropic UNKNOWN policy blocks routing");
    assert.ok(plan.blockedReasons.some((r) => r.includes("openai")));
    assert.ok(plan.blockedReasons.some((r) => r.includes("openrouter")));
    assert.ok(plan.blockedReasons.some((r) => r.includes("local")));
  });

  it("I4. registry accounts are defensive copies (quota + model lists)", () => {
    const system = createPhase2System();
    const registered = system.accountRegistry.get("acct_openai")!;
    registered.availableModels.push("mutated");
    registered.quota = quotaFor("openai", "acct_openai");
    const again = system.accountRegistry.get("acct_openai")!;
    assert.ok(!again.availableModels.includes("mutated"));
    assert.equal(again.quota, null, "quota mutations must not leak into the registry");

    const account = system.providerRegistry.get("openai")!.getAccount();
    account.availableModels.push("mutated2");
    assert.ok(!system.providerRegistry.get("openai")!.getAccount().availableModels.includes("mutated2"));
  });

  it("I5. createPhase1System remains mock-only", () => {
    const system = createPhase1System();
    assert.equal(system.providers.length, 6);
    for (const id of ["anthropic", "openai", "openrouter", "local", "gemini"]) {
      assert.equal(system.providerRegistry.has(id), false, `${id} must not exist in phase1`);
    }
  });
});

// ===========================================================================
// J. Multi-provider routing + fallback across real providers
// ===========================================================================
describe("Phase 2.9 — Multi-provider routing and fallback", () => {
  function realRouter(providers: ProviderAdapter[]): ModelRouter {
    const policies: ProviderPolicy[] = providers.map((p) => ({
      ...(p.providerId === "anthropic" ? createAnthropicPolicy(p.providerId)
        : p.providerId === "openai" ? createOpenAIPolicy(p.providerId)
        : p.providerId === "openrouter" ? createOpenRouterPolicy(p.providerId)
        : createOllamaPolicy(p.providerId)),
      policyStatus: "ALLOWED",
      reviewRequiredBeforeUse: false,
    }));
    return new ModelRouter(providers, new PolicyEngine(policies));
  }

  it("J1. after policy approval, real providers with known quota are selected and ranked", () => {
    const anthropic = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY,
      makeAccount("anthropic", { quota: quotaFor("anthropic", "acct_anthropic_test") }), ANTHROPIC_MODELS);
    const openai = new OpenAIProvider("openai", FAKE_OPENAI_KEY,
      makeAccount("openai", { quota: quotaFor("openai", "acct_openai_test") }), OPENAI_MODELS);
    const router = realRouter([openai, anthropic]);
    const plan = router.buildResourcePlan(mission(), fixedDifficulty());
    assert.ok(plan.selected, "a real provider must be selected when policy is ALLOWED and quota known");
    assert.ok(["openai", "anthropic"].includes(plan.selected!.providerId));
    assert.equal(plan.selected!.modelId, "claude-3-7-sonnet", "highest quality model ranks first");
  });

  it("J2. UNKNOWN quota still blocks real providers even with ALLOWED policy", () => {
    const anthropic = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY, makeAccount("anthropic"), ANTHROPIC_MODELS);
    const router = realRouter([anthropic]);
    const plan = router.buildResourcePlan(mission(), fixedDifficulty());
    assert.equal(plan.selected, null);
    assert.ok(plan.blockedReasons.some((r) => r.includes("quota")), "UNKNOWN quota must block routing");
  });

  it("J3. executor falls back from failing anthropic (429) to succeeding openai and completes", async (t) => {
    const root = join(tmpdir(), `phase29_fallback_${Math.random().toString(36).slice(2)}`);
    t.after(() => rm(root, { recursive: true, force: true }));

    const anthropic = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY,
      makeAccount("anthropic", { quota: quotaFor("anthropic", "acct_anthropic_test") }), ANTHROPIC_MODELS,
      captureFetch(async () => okResponse({ error: { type: "rate_limit_error", message: "rate limit" } }, 429)).fetchImpl);
    const openai = new OpenAIProvider("openai", FAKE_OPENAI_KEY,
      makeAccount("openai", { quota: quotaFor("openai", "acct_openai_test") }), OPENAI_MODELS,
      captureFetch(async () => okResponse({
        choices: [{ message: { role: "assistant", content: "fell back" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      })).fetchImpl);

    const accountRegistry = new AccountRegistry();
    accountRegistry.register(anthropic.getAccount());
    accountRegistry.register(openai.getAccount());
    const quotaManager = new QuotaManager();
    const router = realRouter([anthropic, openai]);
    const executor = new WorkflowExecutor([anthropic, openai], router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, quotaManager);

    const mission = makeMission("Phase 2.9 J3 fallback task", "t29_j3");
    const result = await executor.execute(mission, singleNodePlan(mission.taskId));

    assert.equal(result.state.status, "completed");
    assert.equal(result.state.routeHistory.length, 1, "route history records the successful route only");
    assert.equal(result.state.routeHistory[0].providerId, "openai", "fallback must land on openai after anthropic 429");
    assert.equal(result.state.failedNodeIds.length, 0);
    assert.ok(result.state.completedNodeIds.includes("n1"));
  });

  it("J4. all real providers failing → mission fails with classified, redacted errors", async (t) => {
    const root = join(tmpdir(), `phase29_allfail_${Math.random().toString(36).slice(2)}`);
    t.after(() => rm(root, { recursive: true, force: true }));

    const anthropic = new AnthropicProvider("anthropic", FAKE_ANTHROPIC_KEY,
      makeAccount("anthropic", { quota: quotaFor("anthropic", "acct_anthropic_test") }), ANTHROPIC_MODELS,
      captureFetch(async () => okResponse({ error: { type: "rate_limit_error", message: `rate limit leaked ${FAKE_ANTHROPIC_KEY}` } }, 429)).fetchImpl);
    const openai = new OpenAIProvider("openai", FAKE_OPENAI_KEY,
      makeAccount("openai", { quota: quotaFor("openai", "acct_openai_test") }), OPENAI_MODELS,
      captureFetch(async () => okResponse({ error: { message: "Incorrect API key" } }, 401)).fetchImpl);

    const accountRegistry = new AccountRegistry();
    accountRegistry.register(anthropic.getAccount());
    accountRegistry.register(openai.getAccount());
    const router = realRouter([anthropic, openai]);
    const executor = new WorkflowExecutor([anthropic, openai], router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, new QuotaManager());

    const mission = makeMission("Phase 2.9 J4 all-fail task", "t29_j4");
    const plan = singleNodePlan(mission.taskId);
    const result = await executor.execute(mission, plan);

    assert.equal(result.state.status, "failed");
    assert.ok(result.state.failedNodeIds.includes("n1"));
    assert.ok(plan.nodes[0].error!.includes("RATE_LIMIT"), "classified error must be recorded on the node");
    assert.ok(!JSON.stringify(result.state).includes(FAKE_ANTHROPIC_KEY), "secrets must not leak into state");
  });

  it("J5. rate-limit headers from a real provider update registry quota via QuotaManager", async (t) => {
    const root = join(tmpdir(), `phase29_headers_${Math.random().toString(36).slice(2)}`);
    t.after(() => rm(root, { recursive: true, force: true }));

    const openai = new OpenAIProvider("openai", FAKE_OPENAI_KEY,
      makeAccount("openai", { quota: quotaFor("openai", "acct_openai_test") }), OPENAI_MODELS,
      captureFetch(async () => okResponse({
        choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }, 200, { "x-ratelimit-remaining-tokens": "9000", "x-ratelimit-remaining-requests": "45" })).fetchImpl);

    const accountRegistry = new AccountRegistry();
    accountRegistry.register(openai.getAccount());
    const quotaManager = new QuotaManager();
    const router = realRouter([openai]);
    const executor = new WorkflowExecutor([openai], router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, quotaManager);

    const mission = makeMission("Phase 2.9 J5 headers task", "t29_j5");
    const result = await executor.execute(mission, singleNodePlan(mission.taskId));
    assert.equal(result.state.status, "completed");

    const updated = accountRegistry.get("acct_openai_test")!.quota!;
    assert.equal(updated.tpmRemaining, 9000);
    assert.equal(updated.rpmRemaining, 45);
    assert.equal(updated.source, "api");
  });

  it("J6. streamed responses carry rate-limit headers into quota reconciliation", async (t) => {
    const root = join(tmpdir(), `phase29_streamheaders_${Math.random().toString(36).slice(2)}`);
    t.after(() => rm(root, { recursive: true, force: true }));

    const encoder = new TextEncoder();
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":null}]}\n\n"));
        controller.enqueue(encoder.encode("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5,\"total_tokens\":15}}\n\n"));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });

    const openai = new OpenAIProvider("openai", FAKE_OPENAI_KEY,
      makeAccount("openai", { quota: quotaFor("openai", "acct_openai_test") }), OPENAI_MODELS,
      captureFetch(async () => new Response(streamed, {
        status: 200,
        headers: { "content-type": "text/event-stream", "x-ratelimit-remaining-tokens": "5555", "x-ratelimit-remaining-requests": "30" },
      })).fetchImpl);

    const accountRegistry = new AccountRegistry();
    accountRegistry.register(openai.getAccount());
    const quotaManager = new QuotaManager();
    const router = realRouter([openai]);
    const executor = new WorkflowExecutor([openai], router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, quotaManager);

    const mission = makeMission("Phase 2.9 J6 stream headers task", "t29_j6");
    const result = await executor.execute(mission, singleNodePlan(mission.taskId), { preferStreaming: true });
    assert.equal(result.state.status, "completed");

    const updated = accountRegistry.get("acct_openai_test")!.quota!;
    assert.equal(updated.tpmRemaining, 5555, "streamed x-ratelimit-remaining-tokens must reconcile quota");
    assert.equal(updated.rpmRemaining, 30, "streamed x-ratelimit-remaining-requests must reconcile quota");
    assert.equal(updated.source, "api");
  });
});

// ===========================================================================
// Helpers (mission/plan/difficulty shapes matching earlier phases)
// ===========================================================================
function mission(): MissionBrief {
  return {
    taskId: "t29",
    objective: "Phase 2.9 provider routing",
    successCriteria: ["ok"],
    context: "",
    requiredOutput: "text",
    constraints: [],
    resources: [],
    deadline: null,
    qualityTarget: "balanced",
    riskLevel: "low",
    userApprovalPolicy: "autonomous_low_risk",
    knownUnknowns: [],
    openQuestions: [],
  };
}

function fixedDifficulty(): DifficultyProfile {
  return {
    reasoningComplexity: "low",
    codingComplexity: "low",
    researchComplexity: "low",
    contextRequirements: "small",
    toolComplexity: "none",
    uncertainty: "low",
    risk: "low",
    expectedInputTokens: 2000,
    expectedOutputTokens: 1000,
    expectedToolCalls: 0,
  };
}

function makeMission(objective: string, taskId: string): MissionBrief {
  return {
    ...mission(),
    taskId: `${taskId}_${Math.random().toString(36).slice(2, 8)}`,
    objective,
  };
}

function singleNodePlan(taskId: string): WorkflowPlan {
  return {
    taskId,
    planId: `p_${taskId}`,
    nodes: [
      {
        nodeId: "n1",
        kind: "research",
        title: "single node",
        status: "pending",
        dependsOn: [],
        assignedTo: "agent",
        expectedTokens: 500,
        verification: [],
        requiresApproval: false,
      },
    ],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
}
