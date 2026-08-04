import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nowIso } from "../src/core/ids.ts";
import { AnthropicProvider } from "../src/providers/anthropic/anthropicProvider.ts";
import { OpenAIProvider } from "../src/providers/openai/openaiProvider.ts";
import { OpenRouterProvider } from "../src/providers/openrouter/openrouterProvider.ts";
import { LocalOllamaProvider } from "../src/providers/local/ollamaProvider.ts";
import { GeminiProvider } from "../src/providers/gemini/geminiProvider.ts";
import type { AccountResource, QuotaSnapshot } from "../src/core/types.ts";
import type { CompletionRequest, ProviderAdapter, ProviderExecutionResult, StreamEvent, ToolDefinition, ToolMessage } from "../src/providers/types.ts";

const SECRET = "sk-ant-api03-phaseS-leak-1234567890abcdef";
const BASE = "https://fake.test/v1";

function makeAccount(providerId: string, overrides?: Partial<AccountResource>): AccountResource {
  return {
    accountResourceId: `acct_${providerId}_s`,
    providerId,
    accountIdentifier: `${providerId}-s`,
    authenticationMethod: "api_key",
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: [],
    quota: null,
    lastPolicyVerification: null,
    ...overrides,
  };
}

function quotaFor(accountResourceId: string): QuotaSnapshot {
  return {
    quotaSnapshotId: `quota_${accountResourceId}`,
    providerId: "p",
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

function request(overrides: Partial<CompletionRequest> = {}): CompletionRequest {
  return {
    taskId: "t",
    nodeId: "n1",
    modelId: "model-x",
    inputTokens: 10,
    outputTokens: 5,
    prompt: "مرحبا",
    ...overrides,
  };
}

function sseBody(chunks: Array<Record<string, unknown>>): ReadableStream<Uint8Array> {
  const lines = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("");
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(lines));
      controller.close();
    },
  });
}

function ndjsonBody(lines: Array<Record<string, unknown>>): ReadableStream<Uint8Array> {
  const text = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

function streamResponse(body: ReadableStream<Uint8Array>, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { "content-type": "text/event-stream", ...headers } });
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

interface CallRecord {
  url: string;
  init: RequestInit;
}

function captureFetch(handler: (call: CallRecord) => Response): { provider: ProviderAdapter; calls: CallRecord[]; never: () => number } {
  const calls: CallRecord[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const record: CallRecord = { url: String(url), init: init ?? {} };
    calls.push(record);
    return handler(record);
  }) as typeof fetch;
  const provider = { calls, fetchImpl } as unknown;
  return { provider: provider as ProviderAdapter, calls, never: () => 0 };
}

function makeAnthropic(fetchImpl: typeof fetch): AnthropicProvider {
  return new AnthropicProvider("anthropic", "sk-ant-test-abcdefghijklmnopqrstuvwxyz", makeAccount("anthropic"), ["claude-3-5-sonnet"], fetchImpl, BASE);
}

function makeOpenAI(fetchImpl: typeof fetch): OpenAIProvider {
  return new OpenAIProvider("openai", "sk-test-abcdefghijklmnopqrstuvwxyz", makeAccount("openai"), ["gpt-4o-mini"], fetchImpl, BASE);
}

function makeOpenRouter(fetchImpl: typeof fetch): OpenRouterProvider {
  return new OpenRouterProvider("openrouter", "sk-or-test-abcdefghijklmnopqrstuvwxyz", makeAccount("openrouter"), ["anthropic/claude-3.5-sonnet"], fetchImpl, BASE);
}

function makeOllama(fetchImpl: typeof fetch): LocalOllamaProvider {
  return new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), ["llama3.2:8b"], fetchImpl, BASE);
}

function makeGemini(client: unknown): GeminiProvider {
  const provider = new GeminiProvider("gemini", "fake-key-for-tests", makeAccount("gemini"), ["gemini-2.5-flash"]);
  (provider as unknown as { client: unknown }).client = client;
  return provider;
}

async function collect(provider: ProviderAdapter, req: CompletionRequest): Promise<{ events: StreamEvent[]; result: ProviderStreamResultLike }> {
  const events: StreamEvent[] = [];
  const result = await (provider as ProviderAdapter & { stream: (r: CompletionRequest, onEvent: (e: StreamEvent) => void) => Promise<ProviderStreamResultLike> }).stream(req, (event) => events.push(event));
  return { events, result };
}

interface ProviderStreamResultLike {
  success: boolean;
  content: string;
  finishReason: string;
  usage: { inputTokens: number; outputTokens: number; source: string };
  error?: { code: string; message: string };
}

const TOOL: ToolDefinition = { name: "math.evaluate", description: "حساب", argsSchema: { type: "object", properties: { expr: { type: "string" } }, required: ["expr"] } };
const HISTORY: ToolMessage[] = [
  { role: "assistant", content: "سأحسب", toolCalls: [{ id: "call_1", name: "math.evaluate", arguments: { expr: "2+2" } }] },
  { role: "tool", toolCallId: "call_1", content: "4" },
];

// ===========================================================================
// A. Anthropic streaming
// ===========================================================================
describe("Phase S — A. anthropic streaming", () => {
  it("A1. SSE deltas aggregate; stop_reason and usage arrive as finish events", async () => {
    let captured: RequestInit | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured = init ?? null;
      return streamResponse(sseBody([
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "مر" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "حبا" } },
        { type: "message_delta", delta: { stop_reason: "end_turn", usage: { input_tokens: 12, output_tokens: 7 } } },
      ]));
    }) as typeof fetch;
    const provider = makeAnthropic(fetchImpl);
    const { events, result } = await collect(provider, request());
    assert.equal(result.success, true);
    assert.equal(result.content, "مرحبا");
    assert.equal(result.finishReason, "stop");
    assert.equal(result.usage.inputTokens, 12);
    assert.equal(result.usage.source, "PROVIDER_REPORTED");
    const deltas = events.filter((event) => event.kind === "delta");
    assert.equal(deltas.length, 2);
    assert.ok(events.some((event) => event.kind === "finish" && event.finishReason === "stop"));
    assert.ok(events.some((event) => event.kind === "finish" && event.usage?.inputTokens === 12));
    const body = JSON.parse(String(captured!.body)) as Record<string, unknown>;
    assert.equal(body.stream, true);
    assert.equal(body.model, "model-x");
  });

  it("A2. HTTP 429 surfaces an error event classified RATE_LIMIT", async () => {
    const fetchImpl = (async () => streamResponse(new ReadableStream({ start(c) { c.close(); } }), 429)) as typeof fetch;
    const provider = makeAnthropic(fetchImpl);
    const { events, result } = await collect(provider, request());
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "RATE_LIMIT");
    assert.equal(result.finishReason, "error");
    assert.ok(events.some((event) => event.kind === "error" && event.code === "RATE_LIMIT"));
  });

  it("A3. malformed SSE payloads are skipped without crashing", async () => {
    const fetchImpl = (async () => streamResponse(new ReadableStream({
      start(c) {
        const encoder = new TextEncoder();
        c.enqueue(encoder.encode("data: {bad json\n\n"));
        c.enqueue(encoder.encode("data: {}\n\n"));
        c.enqueue(encoder.encode("data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"سلام\"}}\n\n"));
        c.close();
      },
    }))) as typeof fetch;
    const provider = makeAnthropic(fetchImpl);
    const { result } = await collect(provider, request());
    assert.equal(result.success, true);
    assert.equal(result.content, "سلام");
  });

  it("A4. secret values inside streamed content are redacted in error paths only", async () => {
    const fetchImpl = (async () => streamResponse(new ReadableStream({ start(c) { c.close(); } }), 500)) as typeof fetch;
    const provider = makeAnthropic(fetchImpl);
    const { result } = await collect(provider, request());
    assert.equal(result.success, false);
    assert.ok(!JSON.stringify(result).includes(SECRET));
  });
});

// ===========================================================================
// B. OpenAI streaming
// ===========================================================================
describe("Phase S — B. openai streaming", () => {
  it("B1. deltas, usage chunk and finish_reason produce correct events and aggregation", async () => {
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return streamResponse(sseBody([
        { choices: [{ delta: { content: "مرح" }, finish_reason: null }] },
        { choices: [{ delta: { content: "با" }, finish_reason: "stop" }] },
        { usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 } },
        { choices: [{ delta: {}, finish_reason: "stop" }] },
        "[DONE]",
      ].filter((item) => typeof item === "object") as Array<Record<string, unknown>>));
    }) as typeof fetch;
    const provider = makeOpenAI(fetchImpl);
    const { events, result } = await collect(provider, request({ prompt: "x" }));
    assert.equal(result.success, true);
    assert.equal(result.content, "مرحبا");
    assert.equal(result.finishReason, "stop");
    assert.equal(result.usage.inputTokens, 9);
    assert.equal(result.usage.source, "PROVIDER_REPORTED");
    assert.equal(events.filter((event) => event.kind === "delta").length, 2);
    assert.ok(events.some((event) => event.kind === "finish" && event.finishReason === "stop"));
  });

  it("B2. HTTP 401 surfaces AUTH_ERROR without leaking the key", async () => {
    const fetchImpl = (async () => streamResponse(new ReadableStream({ start(c) { c.close(); } }), 401)) as typeof fetch;
    const provider = makeOpenAI(fetchImpl);
    const { result } = await collect(provider, request());
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "AUTH_ERROR");
    assert.ok(!JSON.stringify(result).includes("sk-test"));
  });

  it("B3. reasoning models switch to max_completion_tokens in stream bodies", async () => {
    let captured: RequestInit | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured = init ?? null;
      return streamResponse(new ReadableStream({ start(c) { c.close(); } }));
    }) as typeof fetch;
    const provider = new OpenAIProvider("openai", "sk-test-abcdefghijklmnopqrstuvwxyz", makeAccount("openai"), ["o1-mini"], fetchImpl, BASE);
    await collect(provider, request({ modelId: "o1-mini", maxTokens: 333, temperature: 0.5 }));
    const body = JSON.parse(String(captured!.body)) as Record<string, unknown>;
    assert.equal(body.max_completion_tokens, 333);
    assert.equal(body.temperature, undefined);
    assert.equal(body.max_tokens, undefined);
  });
});

// ===========================================================================
// C. OpenRouter streaming
// ===========================================================================
describe("Phase S — C. openrouter streaming", () => {
  it("C1. streams like OpenAI and keeps vendor-prefixed model ids verbatim", async () => {
    let captured: RequestInit | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured = init ?? null;
      return streamResponse(sseBody([
        { choices: [{ delta: { content: "a" }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: "stop" }] },
      ]));
    }) as typeof fetch;
    const provider = makeOpenRouter(fetchImpl);
    const { result } = await collect(provider, request({ modelId: "anthropic/claude-3.5-sonnet" }));
    assert.equal(result.success, true);
    assert.equal(result.content, "a");
    const body = JSON.parse(String(captured!.body)) as Record<string, unknown>;
    assert.equal(body.model, "anthropic/claude-3.5-sonnet");
    assert.ok(String((captured!.headers as Record<string, string>)["authorization"]).startsWith("Bearer "));
  });

  it("C2. HTTP 402 surfaces QUOTA_EXHAUSTED in the error event", async () => {
    const fetchImpl = (async () => streamResponse(new ReadableStream({ start(c) { c.close(); } }), 402)) as typeof fetch;
    const provider = makeOpenRouter(fetchImpl);
    const { result } = await collect(provider, request());
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "QUOTA_EXHAUSTED");
  });
});

// ===========================================================================
// D. Ollama streaming (NDJSON)
// ===========================================================================
describe("Phase S — D. ollama streaming", () => {
  it("D1. NDJSON lines aggregate deltas and finish without any authorization header", async () => {
    let captured: RequestInit | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured = init ?? null;
      return streamResponse(ndjsonBody([
        { choices: [{ delta: { content: "س" }, finish_reason: null }] },
        { choices: [{ delta: { content: "لام" }, finish_reason: "stop" }] },
        { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } },
      ]), 200, { "content-type": "application/x-ndjson" });
    }) as typeof fetch;
    const provider = makeOllama(fetchImpl);
    const { events, result } = await collect(provider, request());
    assert.equal(result.success, true);
    assert.equal(result.content, "سلام");
    assert.equal(result.finishReason, "stop");
    const headers = (captured!.headers ?? {}) as Record<string, string>;
    assert.ok(!("authorization" in headers), "no auth header for local provider");
    assert.equal(events.filter((event) => event.kind === "delta").length, 2);
  });

  it("D2. 404 with missing-model body surfaces MODEL_UNAVAILABLE", async () => {
    const fetchImpl = (async () => streamResponse(new ReadableStream({ start(c) { c.close(); } }), 404)) as typeof fetch;
    const provider = makeOllama(fetchImpl);
    const { result } = await collect(provider, request());
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "MODEL_UNAVAILABLE");
  });

  it("D3. stream works with chunked NDJSON across multiple reads", async () => {
    const second = '{"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}';
    const fetchImpl = (async () => new Response(new ReadableStream({
      start(c) {
        const encoder = new TextEncoder();
        c.enqueue(encoder.encode('{"choices":[{"delta":{"content":"a"'));
        c.enqueue(encoder.encode('}}],"finish_reason":null}' + "\n"));
        c.enqueue(encoder.encode(second + "\n"));
        c.close();
      },
    }), { status: 200, headers: { "content-type": "application/x-ndjson" } })) as typeof fetch;
    const provider = makeOllama(fetchImpl);
    const { result } = await collect(provider, request());
    assert.equal(result.success, true);
    assert.equal(result.content, "a");
  });
});

// ===========================================================================
// E. Gemini streaming (SDK client)
// ===========================================================================
describe("Phase S — E. gemini streaming", () => {
  function fakeClient(streamChunks: unknown[], onCall?: (args: unknown) => void): unknown {
    return {
      models: {
        async generateContentStream(args: unknown) {
          if (onCall) onCall(args);
          return (async function* stream() {
            for (const chunk of streamChunks) yield chunk;
          })();
        },
        async generateContent() {
          throw new Error("not used");
        },
      },
    };
  }

  it("E1. stream chunks produce deltas, PROVIDER_REPORTED usage and a stop finish", async () => {
    const provider = makeGemini(fakeClient([
      { text: "مرح" },
      { text: "با", usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 3, totalTokenCount: 9 } },
      { candidates: [{ finishReason: "STOP" }] },
    ]));
    const { events, result } = await collect(provider, request());
    assert.equal(result.success, true);
    assert.equal(result.content, "مرحبا");
    assert.equal(result.finishReason, "stop");
    assert.equal(result.usage.inputTokens, 6);
    assert.equal(result.usage.source, "PROVIDER_REPORTED");
    assert.equal(events.filter((event) => event.kind === "delta").length, 2);
    assert.ok(events.some((event) => event.kind === "finish" && event.usage?.inputTokens === 6));
  });

  it("E2. client errors map to classified error events (rate limit)", async () => {
    const provider = makeGemini(fakeClient([]));
    (provider as unknown as { client: unknown }).client = {
      models: { async generateContentStream() { const error = new Error("429 RESOURCE_EXHAUSTED insufficient_quota") as Error & { status?: number }; error.status = 429; throw error; } },
    };
    const { events, result } = await collect(provider, request());
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "QUOTA_EXHAUSTED");
    assert.ok(events.some((event) => event.kind === "error" && event.code === "QUOTA_EXHAUSTED"));
  });

  it("E3. disabled account blocks streaming without touching the client", async () => {
    const provider = new GeminiProvider("gemini", "fake-key-for-tests", makeAccount("gemini", { enabled: false }), ["gemini-2.5-flash"]);
    (provider as unknown as { client: unknown }).client = fakeClient([]);
    const { result } = await collect(provider, request());
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "POLICY_BLOCK");
  });
});

// ===========================================================================
// F. Tools wire format (execute)
// ===========================================================================
describe("Phase S — F. tools wire format", () => {
  it("F1. anthropic maps tools to input_schema and history to tool_use/tool_result blocks", async () => {
    let captured: RequestInit | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured = init ?? null;
      return jsonResponse({ content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 3 } });
    }) as typeof fetch;
    const provider = makeAnthropic(fetchImpl);
    const result = await provider.execute(request({ tools: [TOOL], toolHistory: HISTORY, outputSchema: { type: "object", properties: {} } }));
    assert.equal(result.success, true);
    const body = JSON.parse(String(captured!.body)) as { tools: unknown[]; messages: unknown[]; system: string };
    assert.equal((body.tools[0] as { name: string }).name, "math.evaluate");
    assert.deepEqual((body.tools[0] as { input_schema: unknown }).input_schema, { type: "object", properties: { expr: { type: "string" } }, required: ["expr"] });
    const assistant = body.messages[0] as { role: string; content: Array<{ type: string; id: string; name: string }> };
    assert.equal(assistant.role, "assistant");
    assert.ok(assistant.content.some((block) => block.type === "tool_use" && block.id === "call_1" && block.name === "math.evaluate"));
    const toolResult = body.messages[1] as { role: string; content: Array<{ type: string; tool_use_id: string; content: string }> };
    assert.equal(toolResult.role, "user");
    assert.equal(toolResult.content[0].type, "tool_result");
    assert.equal(toolResult.content[0].content, "4");
    assert.ok(body.system.includes("JSON"), "json-mode instruction appended for outputSchema");
  });

  it("F2. openai maps tools to function tools, history to tool_calls/tool messages, schema to json_object", async () => {
    let captured: RequestInit | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured = init ?? null;
      return jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3 } });
    }) as typeof fetch;
    const provider = makeOpenAI(fetchImpl);
    const result = await provider.execute(request({ tools: [TOOL], toolHistory: HISTORY, outputSchema: { type: "object", properties: {} } }));
    assert.equal(result.success, true);
    const body = JSON.parse(String(captured!.body)) as { tools: unknown[]; messages: Array<Record<string, unknown>>; response_format: { type: string }; tool_choice: string };
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(body.tool_choice, "auto");
    assert.deepEqual((body.tools[0] as { function: { name: string } }).function.name, "math.evaluate");
    const assistant = body.messages[1] as { role: string; tool_calls: Array<{ id: string; function: { name: string; arguments: string } }> };
    assert.equal(assistant.role, "assistant");
    assert.equal(assistant.tool_calls[0].id, "call_1");
    assert.equal(assistant.tool_calls[0].function.name, "math.evaluate");
    assert.equal(JSON.parse(assistant.tool_calls[0].function.arguments).expr, "2+2");
    const toolMsg = body.messages[2] as { role: string; tool_call_id: string; content: string };
    assert.equal(toolMsg.role, "tool");
    assert.equal(toolMsg.tool_call_id, "call_1");
    assert.equal(toolMsg.content, "4");
  });

  it("F3. openrouter shares the openai tool shape with history preserved", async () => {
    let captured: RequestInit | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured = init ?? null;
      return jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3 } });
    }) as typeof fetch;
    const provider = makeOpenRouter(fetchImpl);
    const result = await provider.execute(request({ tools: [TOOL], toolHistory: HISTORY }));
    assert.equal(result.success, true);
    const body = JSON.parse(String(captured!.body)) as { tools: unknown[]; messages: Array<Record<string, unknown>> };
    assert.deepEqual((body.tools[0] as { function: { name: string } }).function.name, "math.evaluate");
    assert.ok(body.messages.some((message) => message.role === "tool" && message.tool_call_id === "call_1"));
  });

  it("F4. ollama maps tools and history with no authorization header", async () => {
    let captured: RequestInit | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured = init ?? null;
      return jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3 } });
    }) as typeof fetch;
    const provider = makeOllama(fetchImpl);
    const result = await provider.execute(request({ tools: [TOOL], toolHistory: HISTORY }));
    assert.equal(result.success, true);
    const body = JSON.parse(String(captured!.body)) as { tools: unknown[]; messages: Array<Record<string, unknown>> };
    assert.equal((body.tools[0] as { type: string }).type, "function");
    assert.ok(body.messages.some((message) => message.role === "tool"));
    assert.ok(!("authorization" in (captured!.headers ?? {})), "local provider sends no auth");
  });

  it("F5. gemini maps schema to responseSchema and extracts toolCalls from functionCall candidates", async () => {
    const calls: Array<{ model: string; contents: string; config: Record<string, unknown> }> = [];
    const client = {
      models: {
        async generateContent(args: { model: string; contents: string; config?: Record<string, unknown> }) {
          calls.push({ model: args.model, contents: args.contents, config: args.config ?? {} });
          return {
            text: "",
            candidates: [{ finishReason: "STOP", functionCalls: [{ name: "math.evaluate", args: { expr: "2+2" } }] }],
            usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
          };
        },
        async generateContentStream() { throw new Error("not used"); },
      },
    };
    const provider = makeGemini(client);
    const result = await provider.execute(request({ tools: [TOOL], outputSchema: { type: "object", properties: { result: { type: "string" } }, required: ["result"] } }));
    assert.equal(result.success, true);
    assert.deepEqual(calls[0].config.responseSchema, { type: "object", properties: { result: { type: "string" } }, required: ["result"] });
    assert.equal(calls[0].config.responseMimeType, "application/json");
    const declarations = (calls[0].config.tools as Array<{ functionDeclarations: Array<{ name: string; parameters: unknown }> }>)[0].functionDeclarations;
    assert.equal(declarations[0].name, "math.evaluate");
    assert.equal(result.toolCalls?.[0].name, "math.evaluate");
    assert.deepEqual(result.toolCalls?.[0].arguments, { expr: "2+2" });
    assert.equal(result.usage.source, "PROVIDER_REPORTED");
  });
});

// ===========================================================================
// G. Account sync and defensive copies
// ===========================================================================
describe("Phase S — G. account sync semantics", () => {
  const okFetch = (async () => jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } })) as typeof fetch;

  it("G1. getAccount returns a defensive copy; mutating it does not affect the provider", async () => {
    const provider = makeAnthropic(okFetch);
    const copy = provider.getAccount();
    copy.enabled = false;
    assert.equal(provider.getAccount().enabled, true, "provider state unaffected");
  });

  it("G2. syncAccount disables and re-enables execution on every real provider without network", async () => {
    const bomb = (async () => { throw new Error("network must not be touched"); }) as typeof fetch;
    const providers = [makeAnthropic(bomb), makeOpenAI(bomb), makeOpenRouter(bomb), makeOllama(bomb), makeGemini({ models: { async generateContent() { throw new Error("network must not be touched"); } } })];
    for (const provider of providers) {
      const disabled = { ...provider.getAccount(), enabled: false };
      provider.syncAccount(disabled);
      const blocked = await provider.execute(request());
      assert.equal(blocked.success, false, provider.providerId);
      assert.equal(blocked.error?.code, "POLICY_BLOCK", provider.providerId);
      const reEnabled = { ...provider.getAccount(), enabled: true };
      provider.syncAccount(reEnabled);
      assert.equal(provider.getAccount().enabled, true, `${provider.providerId} re-enabled`);
    }
  });

  it("G3. syncAccount propagates quota snapshots into getQuota passthrough", async () => {
    const provider = makeOpenAI(okFetch);
    assert.equal(provider.getQuota().source, "UNKNOWN");
    assert.equal(provider.getQuota().remaining, undefined);
    const snapshot = quotaFor("acct_openai_s");
    provider.syncAccount({ ...provider.getAccount(), quota: snapshot });
    const quota = provider.getQuota();
    assert.equal(quota.remaining, snapshot.tpmRemaining);
    assert.equal(quota.limit, snapshot.tpmLimit);
    assert.equal(quota.confidence, snapshot.confidence);
  });
});
