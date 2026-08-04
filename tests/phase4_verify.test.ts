import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { CredentialResolver, PROVIDER_ENV_MAP } from "../src/core/credentialResolver.ts";
import {
  LIVE_VERIFY_BOUNDS,
  maskedCredentialPresence,
  renderVerifyReport,
  runLiveVerification,
  verifyProvider,
} from "../src/core/liveVerify.ts";
import type { AccountResource, ModelCatalogEntry } from "../src/core/types.ts";
import type { CapabilityMap, CompletionRequest, ProviderAdapter, ProviderExecutionResult, ProviderHealth, Quota, StreamEvent } from "../src/providers/types.ts";
import { nowIso } from "../src/core/ids.ts";

const FAKE_KEY = "sk-phase4-verify-fake-secret-12345678901234567890";
const execFileAsync = promisify(execFile);
const REPO_ROOT = join(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "");

async function withEnv<T>(name: string, value: string | undefined, fn: () => Promise<T> | T): Promise<T> {
  const old = process.env[name];
  try {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    return await fn();
  } finally {
    if (old === undefined) delete process.env[name];
    else process.env[name] = old;
  }
}

function makeAccount(overrides?: Partial<AccountResource>): AccountResource {
  return {
    accountResourceId: "acct_verify_test",
    providerId: "openai",
    accountIdentifier: "openai",
    authenticationMethod: "api_key",
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: [],
    quota: null,
    lastPolicyVerification: null,
    ...overrides,
  };
}

interface ScriptedOptions {
  healthStatus?: ProviderHealth["status"];
  healthReason?: string;
  executeResult?: ProviderExecutionResult | ((request: CompletionRequest) => ProviderExecutionResult);
  streamSupport?: boolean;
  authMethod?: AccountResource["authenticationMethod"];
  captured?: { requests: CompletionRequest[] };
}

function okExecute(request: CompletionRequest): ProviderExecutionResult {
  return {
    success: true,
    content: "ping",
    providerId: "openai",
    modelId: request.modelId,
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, timestamp: nowIso(), source: "PROVIDER_REPORTED" },
    latencyMs: 5,
    finishReason: "stop",
  };
}

function failExecute(code: string, message: string): (request: CompletionRequest) => ProviderExecutionResult {
  return (request: CompletionRequest) => ({
    success: false,
    content: "",
    providerId: "openai",
    modelId: request.modelId,
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp: nowIso(), source: "ESTIMATED" },
    latencyMs: 1,
    finishReason: "error",
    error: { code, message },
  });
}

function makeScriptedProvider(options: ScriptedOptions = {}): ProviderAdapter {
  const captured = options.captured ?? { requests: [] };
  const provider = {
    providerId: "openai",
    providerKind: "openai" as const,
    listModels(): ModelCatalogEntry[] {
      return [{ modelId: "model-a", providerId: "openai", available: true, contextWindowTokens: 128_000, capabilities: {} as CapabilityMap, metadata: { qualityScore: 0.8 } }];
    },
    getAccount() {
      return makeAccount({ authenticationMethod: options.authMethod ?? "api_key" });
    },
    getCapabilities(): CapabilityMap {
      return { reasoning: false, coding: false, research: false, long_context: false, structured_output: false, tool_calling: false, vision: false, image_generation: false, web_search: false, fast_response: false, low_cost: false, high_quality: false };
    },
    estimateTokens(text: string) {
      return text.length;
    },
    getQuota(): Quota {
      return { unit: "tokens", source: "UNKNOWN", confidence: "unknown", observedAt: nowIso() };
    },
    healthCheck(): ProviderHealth {
      return { status: options.healthStatus ?? "AVAILABLE", latencyMs: 3, checkedAt: nowIso(), reason: options.healthReason };
    },
    async execute(request: CompletionRequest): Promise<ProviderExecutionResult> {
      captured.requests.push(request);
      if (typeof options.executeResult === "function") return options.executeResult(request);
      if (options.executeResult) return options.executeResult;
      return okExecute(request);
    },
    complete(request: { taskId: string; nodeId: string; modelId: string; inputTokens: number; outputTokens: number }) {
      return { providerId: "openai", modelId: request.modelId, text: "ping", inputTokens: request.inputTokens, outputTokens: request.outputTokens, latencyMs: 1 };
    },
    classifyError(error: unknown): string {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("429") || message.includes("rate")) return "RATE_LIMIT";
      return "UNKNOWN_ERROR";
    },
  } as unknown as { stream?: (request: CompletionRequest, onEvent: (event: StreamEvent) => void) => Promise<ProviderExecutionResult> } & ProviderAdapter;
  if (options.streamSupport !== false) {
    provider.stream = async (request: CompletionRequest, onEvent: (event: StreamEvent) => void): Promise<ProviderExecutionResult> => {
      const result = typeof options.executeResult === "function" ? options.executeResult(request) : okExecute(request);
      if (result.success) {
        onEvent({ kind: "delta", text: result.content });
        onEvent({ kind: "finish", usage: result.usage, finishReason: result.finishReason });
      }
      return result;
    };
  }
  return provider as ProviderAdapter;
}

/** A healthy provider that classifies invalid-model requests as MODEL_UNAVAILABLE. */
function healthyProvider(options: ScriptedOptions = {}): ProviderAdapter {
  return makeScriptedProvider({
    ...options,
    executeResult: (request) => request.modelId.includes("nonexistent")
      ? failExecute("MODEL_UNAVAILABLE", "model not found")(request)
      : okExecute(request),
  });
}

async function cli(args: string[]): Promise<{ stdout: string; code: number }> {
  try {
    const { stdout } = await execFileAsync(process.execPath, ["src/cli/index.ts", ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, GEMINI_API_KEY: "", ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "", OPENROUTER_API_KEY: "" },
    });
    return { stdout, code: 0 };
  } catch (err) {
    const e = err as { stdout?: string; code?: number };
    return { stdout: e.stdout ?? "", code: e.code ?? 1 };
  }
}

// ===========================================================================
// A. Masked credential presence
// ===========================================================================
describe("Phase 4 — A. masked credential presence", () => {
  it("A1. reports env name, presence and length — never the value", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, () => {
      const presence = maskedCredentialPresence("openai");
      assert.ok(presence);
      assert.equal(presence!.envName, "OPENAI_API_KEY");
      assert.equal(presence!.present, true);
      assert.equal(presence!.length, FAKE_KEY.length);
      assert.ok(!JSON.stringify(presence).includes(FAKE_KEY), "value must never be serialized");
    });
  });

  it("A2. absent credential reports present=false, length 0", async () => {
    await withEnv("OPENAI_API_KEY", undefined, () => {
      const presence = maskedCredentialPresence("openai");
      assert.ok(presence);
      assert.equal(presence!.present, false);
      assert.equal(presence!.length, 0);
    });
  });

  it("A3. providers without an env mapping (local) return null", () => {
    assert.equal(maskedCredentialPresence("local"), null);
    assert.equal(maskedCredentialPresence("unknown-provider"), null);
  });

  it("A4. env mapping is consistent with CredentialResolver", async () => {
    const resolver = new CredentialResolver();
    await withEnv("ANTHROPIC_API_KEY", FAKE_KEY, () => {
      assert.equal(resolver.hasProviderCredential("anthropic"), true);
      assert.equal(maskedCredentialPresence("anthropic")!.present, true);
    });
    assert.equal(PROVIDER_ENV_MAP["gemini"], "GEMINI_API_KEY");
    assert.equal(PROVIDER_ENV_MAP["mock-openai"], "OPENAI_API_KEY");
  });
});

// ===========================================================================
// B. Skip semantics — never fake a pass
// ===========================================================================
describe("Phase 4 — B. skip semantics", () => {
  it("B1. api_key provider without credential is SKIPPED, not passed", async () => {
    await withEnv("OPENAI_API_KEY", undefined, async () => {
      const result = await verifyProvider(makeScriptedProvider());
      assert.equal(result.status, "SKIPPED");
      assert.equal(result.checks[0].status, "SKIP");
      assert.match(result.checks[0].detail ?? "", /no credential/u);
      assert.equal(result.credential!.present, false);
      assert.equal(result.credential!.envName, "OPENAI_API_KEY");
    });
  });

  it("B2. mock providers are never verified", async () => {
    const result = await verifyProvider(makeScriptedProvider({ authMethod: "mock" }));
    assert.equal(result.status, "SKIPPED");
    assert.match(result.checks[0].detail ?? "", /mock/u);
  });

  it("B3. local provider with unreachable daemon is SKIPPED", async () => {
    const result = await verifyProvider(makeScriptedProvider({ authMethod: "local" }), {
      probeLocalDaemon: async () => false,
    });
    assert.equal(result.status, "SKIPPED");
    assert.match(result.checks[0].detail ?? "", /daemon/u);
  });

  it("B4. local provider with reachable daemon proceeds to real checks", async () => {
    const result = await verifyProvider(healthyProvider({ authMethod: "local" }), {
      probeLocalDaemon: async () => true,
    });
    assert.equal(result.status, "VERIFIED");
    assert.equal(result.checks.length, 4);
  });

  it("B5. provider without stream() implementation reports an honest SKIP check", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, async () => {
      const result = await verifyProvider(healthyProvider({ streamSupport: false }));
      assert.equal(result.status, "VERIFIED", "no FAIL, so verified");
      const stream = result.checks.find((check) => check.name === "stream");
      assert.equal(stream!.status, "SKIP");
      assert.match(stream!.detail ?? "", /no stream\(\)/u);
    });
  });
});

// ===========================================================================
// C. PASS / FAIL classification
// ===========================================================================
describe("Phase 4 — C. check classification", () => {
  it("C1. all checks pass → VERIFIED with 4 PASS", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, async () => {
      const result = await verifyProvider(healthyProvider());
      assert.equal(result.status, "VERIFIED");
      assert.equal(result.checks.length, 4);
      for (const check of result.checks) assert.equal(check.status, "PASS", check.name);
    });
  });

  it("C2. execute failure → FAILED with classified detail", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, async () => {
      const result = await verifyProvider(makeScriptedProvider({ executeResult: failExecute("AUTH_ERROR", "bad key") }));
      assert.equal(result.status, "FAILED");
      const execute = result.checks.find((check) => check.name === "execute");
      assert.equal(execute!.status, "FAIL");
      assert.match(execute!.detail ?? "", /AUTH_ERROR/u);
    });
  });

  it("C3. degraded health → FAILED", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, async () => {
      const result = await verifyProvider(makeScriptedProvider({ healthStatus: "UNAVAILABLE", healthReason: "no route" }));
      assert.equal(result.status, "FAILED");
      const health = result.checks.find((check) => check.name === "health");
      assert.equal(health!.status, "FAIL");
    });
  });

  it("C4. classification check fails on UNKNOWN_ERROR", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, async () => {
      const provider = makeScriptedProvider({
        executeResult: (request) => request.modelId.includes("nonexistent")
          ? failExecute("UNKNOWN_ERROR", "weird")(request)
          : okExecute(request),
      });
      const result = await verifyProvider(provider);
      const errorCheck = result.checks.find((check) => check.name === "error_classification");
      assert.equal(errorCheck!.status, "FAIL");
      assert.match(errorCheck!.detail ?? "", /UNKNOWN_ERROR/u);
    });
  });

  it("C5. unexpected success on invalid model → classification check FAIL", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, async () => {
      const result = await verifyProvider(makeScriptedProvider());
      const errorCheck = result.checks.find((check) => check.name === "error_classification");
      assert.equal(errorCheck!.status, "FAIL", "a provider that accepts any model has no classification to prove");
    });
  });

  it("C6. classification check PASSes on a classified error", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, async () => {
      const provider = makeScriptedProvider({
        executeResult: (request) => request.modelId.includes("nonexistent")
          ? failExecute("MODEL_UNAVAILABLE", "model not found")(request)
          : okExecute(request),
      });
      const result = await verifyProvider(provider);
      assert.equal(result.status, "VERIFIED");
      const errorCheck = result.checks.find((check) => check.name === "error_classification");
      assert.equal(errorCheck!.status, "PASS");
      assert.match(errorCheck!.detail ?? "", /MODEL_UNAVAILABLE/u);
    });
  });

  it("C7. requests are bounded by LIVE_VERIFY_BOUNDS", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, async () => {
      const captured = { requests: [] as CompletionRequest[] };
      await verifyProvider(makeScriptedProvider({ captured }));
      assert.ok(captured.requests.length >= 2, "execute + error-classification requests were issued");
      for (const request of captured.requests) {
        assert.ok((request.maxTokens ?? Infinity) <= LIVE_VERIFY_BOUNDS.maxTokensPerRequest, "maxTokens bounded");
        assert.ok((request.prompt?.length ?? 0) <= LIVE_VERIFY_BOUNDS.maxPromptChars, "prompt bounded");
      }
    });
  });
});

// ===========================================================================
// D. Report aggregation and exit-code mapping
// ===========================================================================
describe("Phase 4 — D. report and exit codes", () => {
  it("D1. summary counts verified/pass correctly for two healthy providers", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, async () => {
      const report = await runLiveVerification([healthyProvider(), healthyProvider()]);
      assert.equal(report.summary.verified, 2);
      assert.equal(report.summary.skipped, 0);
      assert.equal(report.summary.pass, 8);
      assert.equal(report.summary.fail, 0);
      assert.equal(report.summary.skip, 0);
    });
  });

  it("D2. a failing provider drives summary.fail > 0 (exit-1 mapping)", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, async () => {
      const report = await runLiveVerification([makeScriptedProvider({ executeResult: failExecute("AUTH_ERROR", "bad key") })]);
      assert.equal(report.summary.failed, 1);
      assert.equal(report.summary.fail, 2, "execute + stream fail; health and classification stay honest");
      assert.ok(report.summary.fail > 0);
    });
  });

  it("D3. skipped-only report has fail 0 and renders the honest summary line", async () => {
    await withEnv("OPENAI_API_KEY", undefined, async () => {
      const report = await runLiveVerification([makeScriptedProvider()]);
      assert.equal(report.summary.fail, 0);
      const rendered = renderVerifyReport(report);
      assert.match(rendered, /لم يُتحقق أي مزود حي/u);
      assert.match(rendered, /تخطي، وليس نجاحاً/u);
    });
  });

  it("D4. rendered report shows masked presence and never the key value", async () => {
    await withEnv("OPENAI_API_KEY", FAKE_KEY, async () => {
      const report = await runLiveVerification([makeScriptedProvider()]);
      const rendered = renderVerifyReport(report);
      assert.match(rendered, /OPENAI_API_KEY/u);
      assert.match(rendered, /موجود/u);
      assert.ok(!rendered.includes(FAKE_KEY), "key value must never be rendered");
      assert.ok(!JSON.stringify(report).includes(FAKE_KEY), "json report must never contain the key");
    });
  });
});

// ===========================================================================
// E. CLI smoke — offline-safe
// ===========================================================================
describe("Phase 4 — E. CLI verify command", () => {
  it("E1. verify without --phase2 is rejected with exit 1", async () => {
    const { stdout, code } = await cli(["verify"]);
    assert.equal(code, 1);
    assert.match(stdout, /Phase 2/u);
  });

  it("E2. verify --phase2 without credentials: all SKIP, exit 0, masked, no secrets", async () => {
    const { stdout, code } = await cli(["verify", "--phase2"]);
    assert.equal(code, 0, "no failures → exit 0");
    for (const envName of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY"]) {
      assert.match(stdout, new RegExp(envName, "u"), `${envName} presence line`);
    }
    assert.match(stdout, /تخطي/u);
    assert.match(stdout, /لم يُتحقق أي مزود حي/u);
    assert.ok(!stdout.includes("sk-"), "no key-shaped material");
    assert.ok(!stdout.includes("AIza"), "no gemini key-shaped material");
  });

  it("E3. verify --phase2 --json emits a parseable masked report", async () => {
    const { stdout, code } = await cli(["verify", "--phase2", "--json"]);
    assert.equal(code, 0);
    const report = JSON.parse(stdout) as { providers: Array<{ providerId: string; status: string; credential: { present: boolean } | null }>; summary: { fail: number } };
    assert.ok(report.providers.length >= 5, "all real providers reported");
    assert.ok(report.providers.every((provider) => provider.status === "SKIPPED"), "no credentials → all skipped");
    assert.equal(report.summary.fail, 0);
  });
});
