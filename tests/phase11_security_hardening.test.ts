import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { nowIso } from "../src/core/ids.ts";
import { redactSecrets, LocalTraceStore } from "../src/core/tracing.ts";
import { AuditTrail } from "../src/core/audit.ts";
import { AnthropicProvider } from "../src/providers/anthropic/anthropicProvider.ts";
import { OpenAIProvider } from "../src/providers/openai/openaiProvider.ts";
import { OpenRouterProvider } from "../src/providers/openrouter/openrouterProvider.ts";
import { LocalOllamaProvider } from "../src/providers/local/ollamaProvider.ts";
import { GeminiProvider } from "../src/providers/gemini/geminiProvider.ts";
import type { AccountResource, RunTrace } from "../src/core/types.ts";
import type { CompletionRequest, ProviderAdapter, StreamEvent } from "../src/providers/types.ts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = join(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "");
const CLI = join(REPO_ROOT, "src", "cli", "index.ts");

const SECRET = "sk-ant-phase11-secret-1234567890abcdef";
const FAKE_KEYS: Record<string, string> = {
  OPENAI_API_KEY: "sk-phase11-openai-secret-1234567890abcdef",
  ANTHROPIC_API_KEY: "sk-ant-phase11-anthropic-secret-1234567890",
  OPENROUTER_API_KEY: "sk-or-phase11-openrouter-secret-1234567890abcdef",
  GEMINI_API_KEY: "AIzaPhase11GeminiSecretKey1234567890",
  OLLAMA_API_KEY: "ollama-phase11-secret-1234567890abcdef",
};

function makeAccount(providerId: string, overrides?: Partial<AccountResource>): AccountResource {
  return {
    accountResourceId: `acct_${providerId}_p11`,
    providerId,
    accountIdentifier: `${providerId}-p11`,
    authenticationMethod: "api_key",
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: [],
    quota: null,
    lastPolicyVerification: null,
    ...overrides,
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

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function streamResponse(body: ReadableStream<Uint8Array>): Response {
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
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

function makeProviders(fetchImpl: typeof fetch, disabled = false): ProviderAdapter[] {
  const base = "https://fake.test/v1";
  const account = (id: string, method: "api_key" | "local" = "api_key") => makeAccount(id, { enabled: !disabled, ...(method === "local" ? { authenticationMethod: "local" as const } : {}) });
  return [
    new AnthropicProvider("anthropic", SECRET, account("anthropic"), ["claude-3-5-sonnet"], fetchImpl, base),
    new OpenAIProvider("openai", SECRET, account("openai"), ["gpt-4o-mini"], fetchImpl, base),
    new OpenRouterProvider("openrouter", SECRET, account("openrouter"), ["anthropic/claude-3.5-sonnet"], fetchImpl, base),
    new LocalOllamaProvider("local", account("local", "local"), ["llama3.2:8b"], fetchImpl, base),
    new GeminiProvider("gemini", SECRET, account("gemini"), ["gemini-2.5-flash"]),
  ];
}

async function collectStream(provider: ProviderAdapter, req: CompletionRequest): Promise<{ events: StreamEvent[]; result: { success: boolean; content: string; latencyMs: number; finishReason: string; error?: { code: string; message: string } } }> {
  const events: StreamEvent[] = [];
  const result = await (provider as ProviderAdapter & { stream: (r: CompletionRequest, onEvent: (e: StreamEvent) => void) => Promise<{ success: boolean; content: string; latencyMs: number; finishReason: string; error?: { code: string; message: string } }> }).stream(req, (event) => events.push(event));
  return { events, result };
}

async function runCli(cwd: string, args: string[]): Promise<{ stdout: string; code: number }> {
  try {
    const { stdout } = await execFileAsync(process.execPath, [CLI, ...args], { cwd, timeout: 120_000 });
    return { stdout, code: 0 };
  } catch (error) {
    const e = error as Error & { code: number; stdout: string };
    return { stdout: e.stdout ?? "", code: e.code ?? 1 };
  }
}

// ===========================================================================
// A. Transport hardening
// ===========================================================================
describe("Phase 11 — A. transport hardening", () => {
  it("A1. non-local providers default to https; ollama stays on loopback localhost", () => {
    const anthropic = new AnthropicProvider("anthropic", SECRET, makeAccount("anthropic"), ["claude-3-5-sonnet"]);
    const openai = new OpenAIProvider("openai", SECRET, makeAccount("openai"), ["gpt-4o-mini"]);
    const openrouter = new OpenRouterProvider("openrouter", SECRET, makeAccount("openrouter"), ["anthropic/claude-3.5-sonnet"]);
    const ollama = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), ["llama3.2:8b"]);
    for (const provider of [anthropic, openai, openrouter]) {
      const baseUrl = (provider as unknown as { baseUrl: string }).baseUrl;
      assert.ok(baseUrl.startsWith("https://"), `${provider.providerId} must default to https, got ${baseUrl}`);
    }
    const ollamaBase = (ollama as unknown as { baseUrl: string }).baseUrl;
    assert.ok(ollamaBase.startsWith("http://127.0.0.1") || ollamaBase.startsWith("http://localhost"), `ollama must be loopback, got ${ollamaBase}`);
    assert.ok(!ollamaBase.startsWith("https:"), "ollama plaintext is allowed only on loopback");
  });

  it("A2. no environment variable can override a provider base URL", async () => {
    const original = new Map<string, string | undefined>();
    const names = ["OPENAI_BASE_URL", "ANTHROPIC_BASE_URL", "OPENROUTER_BASE_URL", "OLLAMA_BASE_URL", "GEMINI_BASE_URL"];
    for (const name of names) {
      original.set(name, process.env[name]);
      process.env[name] = "http://evil.test/v1";
    }
    try {
      const anthropic = new AnthropicProvider("anthropic", SECRET, makeAccount("anthropic"), ["claude-3-5-sonnet"]);
      const openai = new OpenAIProvider("openai", SECRET, makeAccount("openai"), ["gpt-4o-mini"]);
      const openrouter = new OpenRouterProvider("openrouter", SECRET, makeAccount("openrouter"), ["anthropic/claude-3.5-sonnet"]);
      const ollama = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), ["llama3.2:8b"]);
      const gemini = new GeminiProvider("gemini", SECRET, makeAccount("gemini"), ["gemini-2.5-flash"]);
      const expected: Array<[ProviderAdapter, string]> = [
        [anthropic, "https://api.anthropic.com/v1"],
        [openai, "https://api.openai.com/v1"],
        [openrouter, "https://openrouter.ai/api/v1"],
      ];
      for (const [provider, expectedUrl] of expected) {
        assert.equal((provider as unknown as { baseUrl: string }).baseUrl, expectedUrl, `${provider.providerId} must ignore env base-URL overrides`);
      }
      const ollamaBase = (ollama as unknown as { baseUrl: string }).baseUrl;
      assert.ok(ollamaBase.startsWith("http://localhost") || ollamaBase.startsWith("http://127.0.0.1"), "ollama must ignore env base-URL overrides");
      const geminiApi = (gemini as unknown as { apiKey: string }).apiKey;
      assert.equal(geminiApi, SECRET, "gemini uses its own SDK client, never a fetch base URL");
    } finally {
      for (const [name, value] of original) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it("A3. every fetch call site is redirect-hardened with redirect:'error'", async () => {
    const redirectGuard = (handler: (url: string) => Response): typeof fetch => {
      return (async (input: string | URL | Request, init?: RequestInit) => {
        assert.equal(init?.redirect, "error", `fetch call to ${String(input)} must set redirect:'error'`);
        return handler(String(input));
      }) as typeof fetch;
    };
    const anthropic = new AnthropicProvider("anthropic", SECRET, makeAccount("anthropic"), ["claude-3-5-sonnet"],
      redirectGuard(() => jsonResponse({ content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 3 } })), "https://fake.test/v1");
    const openai = new OpenAIProvider("openai", SECRET, makeAccount("openai"), ["gpt-4o-mini"],
      redirectGuard(() => jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3 } })), "https://fake.test/v1");
    const openrouter = new OpenRouterProvider("openrouter", SECRET, makeAccount("openrouter"), ["anthropic/claude-3.5-sonnet"],
      redirectGuard(() => jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3 } })), "https://fake.test/v1");
    const ollama = new LocalOllamaProvider("local", makeAccount("local", { authenticationMethod: "local" }), ["llama3.2:8b"],
      redirectGuard(() => jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3 } })), "https://fake.test/v1");

    for (const provider of [anthropic, openai, openrouter, ollama]) {
      const executed = await provider.execute(request({ modelId: provider.listModels()[0]?.modelId }));
      assert.equal(executed.success, true, `${provider.providerId} execute must succeed under redirect guard`);
    }

    const streamProvider = new OpenAIProvider("openai", SECRET, makeAccount("openai"), ["gpt-4o-mini"],
      redirectGuard(() => streamResponse(sseBody([
        { choices: [{ delta: { content: "ok" }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3 } },
      ]))), "https://fake.test/v1");
    const { result } = await collectStream(streamProvider, request({ modelId: "gpt-4o-mini" }));
    assert.equal(result.success, true, "stream must succeed under redirect guard");
  });
});

// ===========================================================================
// B. Disabled-account pre-network gate
// ===========================================================================
describe("Phase 11 — B. disabled-account pre-network gate", () => {
  it("B1. disabled account blocks execute, stream, countTokens and healthCheck without touching the network", async () => {
    const bomb = (async () => { throw new Error("network must not be touched"); }) as typeof fetch;
    const providers = makeProviders(bomb, true);
    for (const provider of providers) {
      const executed = await provider.execute(request());
      assert.equal(executed.success, false, `${provider.providerId} execute`);
      assert.equal(executed.error?.code, "POLICY_BLOCK", `${provider.providerId} execute code`);

      const { result: streamed, events } = await collectStream(provider, request());
      assert.equal(streamed.success, false, `${provider.providerId} stream`);
      assert.equal(streamed.error?.code, "POLICY_BLOCK", `${provider.providerId} stream code`);
      assert.equal(streamed.latencyMs, 0, `${provider.providerId} stream latency must be 0`);
      assert.ok(events.some((event) => event.kind === "error" && event.code === "POLICY_BLOCK"), `${provider.providerId} stream error event`);

      const counted = await provider.countTokens("hello world secret content");
      assert.equal(counted.source, "ESTIMATED", `${provider.providerId} countTokens must stay local`);

      const health = await Promise.resolve(provider.healthCheck(true));
      assert.equal(health.status, "UNAVAILABLE", `${provider.providerId} healthCheck`);
    }
  });

  it("B2. disabled-account stream emits a POLICY_BLOCK error event before any request construction", async () => {
    const bomb = (async () => { throw new Error("network must not be touched"); }) as typeof fetch;
    const provider = new OpenAIProvider("openai", SECRET, makeAccount("openai", { enabled: false }), ["gpt-4o-mini"], bomb);
    const { events, result } = await collectStream(provider, request());
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "POLICY_BLOCK");
    assert.equal(events.length, 1, "exactly one error event");
    assert.equal(events[0]?.kind, "error");
    assert.equal(events[0]?.code, "POLICY_BLOCK");
  });
});

// ===========================================================================
// C. Redaction
// ===========================================================================
describe("Phase 11 — C. redaction at rest and in transit", () => {
  it("C1. redactSecrets covers keys, JWTs, bearer tokens, api_key JSON and key= query style", () => {
    const samples = [
      "sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456",
      "AIzaSyA1234567890abcdefghijklmnopqrstuvwxyz",
      "AKIAIOSFODNN7EXAMPLE",
      "ghp_123456789012345678901234567890abcdefgh",
      "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc.def",
      '{"api_key":"sk-abcd1234efgh5678ijkl9012"}',
      "url?key=sk-abcd1234efgh5678ijkl9012&model=x",
      "password=super-secret-value-1234567890",
      "-----BEGIN PRIVATE KEY-----\nMIIBVwIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----",
    ];
    for (const sample of samples) {
      const redacted = redactSecrets(sample);
      assert.ok(!/[A-Za-z0-9]{16,}/u.test(redacted.replace(/(?:["'][\s\S]*["'])/g, "")), `sample must be fully redacted: ${sample} -> ${redacted}`);
    }
    assert.ok(!redactSecrets("sk-abcdefghijklmnopqrstuvwxyz123456").includes("sk-abcdef"));
    assert.ok(redactSecrets('{"api_key":"sk-abcd1234efgh5678ijkl9012"}').includes("[REDACTED]"));
  });

  it("C2. trace files are redacted at write time", async () => {
    const root = join(tmpdir(), `p11_trace_${Math.random().toString(36).slice(2)}`);
    try {
      const store = new LocalTraceStore(root);
      const trace: RunTrace = {
        traceId: "tr1",
        taskId: "t_redact",
        nodeId: "n1",
        agent: "agent",
        model: "gpt-4o-mini",
        promptVersion: null,
        skillVersion: null,
        toolsUsed: [],
        inputTokens: 10,
        outputTokens: 5,
        latencyMs: 3,
        result: "failure",
        errors: [`api error with key ${FAKE_KEYS.OPENAI_API_KEY!} embedded`],
        retries: 1,
        configurationId: "cfg",
        redactionStatus: "redacted",
        timestamp: nowIso(),
      };
      await store.record(trace);
      const raw = await readFile(join(root, "t_redact", "traces", "trace.jsonl"), "utf8");
      assert.ok(!raw.includes(FAKE_KEYS.OPENAI_API_KEY!), "trace file must not contain the secret");
      assert.ok(raw.includes("[REDACTED]"), "trace file must contain redaction markers");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("C3. audit entries are redacted before hashing and persisting", async () => {
    const root = join(tmpdir(), `p11_audit_${Math.random().toString(36).slice(2)}`);
    try {
      const trail = new AuditTrail(root);
      const entry = await trail.append({
        level: "error",
        event: "node_failed",
        taskId: "t_redact",
        nodeId: "n1",
        data: { message: `provider echoed key ${FAKE_KEYS.OPENAI_API_KEY!}` },
      });
      assert.ok(!JSON.stringify(entry).includes(FAKE_KEYS.OPENAI_API_KEY!), "returned entry must be redacted");
      const raw = await readFile(join(root, "t_redact.audit.jsonl"), "utf8");
      assert.ok(!raw.includes(FAKE_KEYS.OPENAI_API_KEY!), "audit file must not contain the secret");
      assert.equal(await trail.verify("t_redact"), true, "redaction must not break the hash chain");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("C4. CLI status --json never echoes credential values", async () => {
    const root = join(tmpdir(), `p11_cli_${Math.random().toString(36).slice(2)}`);
    await mkdir(join(root, "workspace"), { recursive: true });
    try {
      const env: Record<string, string> = { ...FAKE_KEYS };
      const { stdout, code } = await execFileAsync(process.execPath, [CLI, "status", "--json"], { cwd: root, env, timeout: 60_000 }).then(
        (result) => ({ stdout: result.stdout, code: 0 }),
        (error: Error & { stdout?: string; code?: number }) => ({ stdout: error.stdout ?? "", code: error.code ?? 1 }),
      );
      assert.equal(code, 0, "status --json must exit 0 on an empty workspace");
      for (const [name, secret] of Object.entries(FAKE_KEYS)) {
        assert.ok(!stdout.includes(secret), `status --json must not leak ${name}`);
      }
      assert.ok(stdout.trim().startsWith("{"), "status --json must emit JSON");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// ===========================================================================
// D. Protected files
// ===========================================================================
describe("Phase 11 — D. protected files never land in the workspace", () => {
  it("D1. CLI runs never create .env, key, pem or credentials files anywhere under the task root", async () => {
    const root = join(tmpdir(), `p11_prot_${Math.random().toString(36).slice(2)}`);
    await mkdir(join(root, "workspace"), { recursive: true });
    try {
      const started = await runCli(root, ["start"]);
      assert.equal(started.code, 0, "start must exit 0");
      const status = await runCli(root, ["status", "--json"]);
      assert.equal(status.code, 0, "status --json must exit 0");

      assert.deepEqual(await readdir(join(root, "workspace")), [], "read-only commands must not create workspace state");

      const task = await runCli(root, ["task", "write a short phase 11 hardening summary"]);
      assert.equal(task.code, 0, `task must exit 0, got ${task.code}`);
      const doctor = await runCli(root, ["doctor"]);
      assert.ok(doctor.stdout.includes("State manifest"), "doctor must report the manifest upgrade");
      const afterTask = await readdir(join(root, "workspace"));
      assert.ok(afterTask.includes(".ai-os"), "doctor must create the versioned manifest");
      const manifest = JSON.parse(await readFile(join(root, "workspace", ".ai-os", "manifest.json"), "utf8")) as { formatVersion: number };
      assert.equal(manifest.formatVersion, 1, "manifest format version");

      const cleaned = await runCli(root, ["clean", "--all"]);
      assert.equal(cleaned.code, 0, "clean --all must exit 0");
      assert.deepEqual(await readdir(join(root, "workspace")), [".ai-os"], "clean --all must remove task data and preserve only the meta dir");

      const protectedPattern = /(^|[/\\])(\.env(\.local|\.prod|\.example)?$|.*\.pem$|.*\.key$|id_rsa($|\.|_)|credentials($|\.))/u;
      const hits: string[] = [];
      const walk = async (dir: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            if (entry.name === "node_modules" || entry.name === ".git") continue;
            await walk(full);
          } else if (protectedPattern.test(full)) {
            hits.push(full);
          }
        }
      };
      await walk(root);
      assert.deepEqual(hits, [], "no protected file may be created by CLI flows");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("D2. no write site in src/ ever targets a protected filename", async () => {
    const { readdir: list } = await import("node:fs/promises");
    const files: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await list(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.name.endsWith(".ts")) files.push(full);
      }
    };
    await walk(join(REPO_ROOT, "src"));
    const offenders: string[] = [];
    for (const file of files) {
      const content = await readFile(file, "utf8");
      const lines = content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!/(writeFile|appendFile|createWriteStream)\s*\(/u.test(line)) continue;
        const target = line.match(/(?:writeFile|appendFile|createWriteStream)\(\s*["']([^"']+)["']/u)?.[1];
        if (!target) continue;
        const name = target.split(/[/\\]/u).pop() ?? target;
        if (/(\.env($|\.)|\.pem$|\.key$|^id_rsa|^credentials)/u.test(name)) {
          offenders.push(`${file}:${i + 1} -> ${target}`);
        }
      }
    }
    assert.deepEqual(offenders, [], "no source write site may target a protected filename");
  });
});

// ===========================================================================
// E. stream closed-reader discipline
// ===========================================================================
describe("Phase 11 — E. stream closed-reader discipline", () => {
  it("E1. a throwing onEvent consumer cannot hang stream(); it settles with the consumer error", async () => {
    const fetchImpl = (async () => streamResponse(sseBody([
      { choices: [{ delta: { content: "a" }, finish_reason: null }] },
      { choices: [{ delta: { content: "b" }, finish_reason: "stop" }] },
    ]))) as typeof fetch;
    const provider = new OpenAIProvider("openai", SECRET, makeAccount("openai"), ["gpt-4o-mini"], fetchImpl, "https://fake.test/v1");
    const settle = new Promise<"settled">((resolve) => {
      provider.stream(request({ modelId: "gpt-4o-mini" }), () => { throw new Error("consumer closed"); })
        .then(() => resolve("settled"), () => resolve("settled"));
    });
    const result = await Promise.race([settle, new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 5_000))]);
    assert.equal(result, "settled", "stream() must settle when the consumer throws");
  });

  it("E2. stream error events themselves are redacted before delivery", async () => {
    const fetchImpl = (async () => jsonResponse({ error: { message: `bad key ${FAKE_KEYS.ANTHROPIC_API_KEY!}` } }, 401)) as typeof fetch;
    const provider = new AnthropicProvider("anthropic", SECRET, makeAccount("anthropic"), ["claude-3-5-sonnet"], fetchImpl, "https://fake.test/v1");
    const { events, result } = await collectStream(provider, request({ modelId: "claude-3-5-sonnet" }));
    assert.equal(result.success, false);
    for (const text of [result.error?.message ?? "", ...events.filter((event) => event.kind === "error").map((event) => event.message ?? "")]) {
      assert.ok(!text.includes(FAKE_KEYS.ANTHROPIC_API_KEY!), "error text must be redacted");
    }
  });
});
