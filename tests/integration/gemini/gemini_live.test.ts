/**
 * Integration test for GeminiProvider with a real API key.
 *
 * These tests ONLY run when GEMINI_API_KEY environment variable is set.
 * They are excluded from the default `npm test` run.
 *
 * Run with: node --test tests/integration/gemini/gemini_live.test.ts
 * or conditionally when GEMINI_API_KEY is present.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import process from "node:process";

import { EVALUATE_TOOL, OUTPUT_SCHEMA, extractJsonObject, validateJsonAgainstSchema, reconcileQuotaLive } from "../liveShared.ts";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim();
const skip = !GEMINI_API_KEY ? describe.skip : describe;

skip("Phase 2.3 — Gemini Live API Integration", () => {
  let provider: import("../../../src/providers/gemini/geminiProvider.ts").GeminiProvider;

  it("create provider with real API key", async () => {
    const { GeminiProvider } = await import("../../../src/providers/gemini/geminiProvider.ts");
    provider = new GeminiProvider("gemini-live", GEMINI_API_KEY!, {
      accountResourceId: "acct_gemini_live",
      providerId: "gemini-live",
      accountIdentifier: "gemini-live",
      authenticationMethod: "api_key",
      policyStatus: "UNKNOWN",
      enabled: true,
      availableModels: ["gemini-2.5-flash"],
      quota: null,
      lastPolicyVerification: null,
    }, ["gemini-2.5-flash"]);
    assert.ok(provider);
  });

  it("healthCheck returns AVAILABLE with real API key", { timeout: 15000 }, async () => {
    const health = await provider.healthCheck(true);
    assert.equal(health.status, "AVAILABLE");
    assert.ok(health.latencyMs > 0, "Latency should be measurable");
  });

  it("simple generateContent works", { timeout: 30000 }, async () => {
    const result = await provider.execute({
      taskId: "int_test",
      nodeId: "ping",
      modelId: "gemini-2.5-flash",
      inputTokens: 10,
      outputTokens: 20,
      prompt: "Say exactly: hello world",
      temperature: 0,
      maxTokens: 50,
    });

    assert.equal(result.success, true, `Execution failed: ${result.error?.message ?? ""}`);
    assert.equal(typeof result.content, "string");
    assert.ok(result.content.length > 0, "Response should have content");
    assert.equal(result.providerId, "gemini-live");
    assert.equal(result.modelId, "gemini-2.5-flash");
    assert.equal(result.finishReason, "stop");
    assert.ok(result.latencyMs > 0, "Latency should be measurable");
    assert.ok(result.usage.totalTokens > 0, "Should report token usage");
    assert.equal(result.usage.source, "PROVIDER_REPORTED", "Should use PROVIDER_REPORTED source");
  });

  it("token estimation via API works", { timeout: 15000 }, async () => {
    const { GoogleGenAI } = await import("@google/genai");
    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY! });
    const response = await ai.models.countTokens({
      model: "gemini-2.5-flash",
      contents: "Hello world, this is a test.",
    });
    assert.ok(typeof response.totalTokens === "number");
    assert.ok(response.totalTokens > 0);
  });

  it("provider countTokens reports PROVIDER_REPORTED usage", { timeout: 15000 }, async () => {
    const result = await provider.countTokens("Hello world, this is a test.");
    assert.equal(result.source, "PROVIDER_REPORTED");
    assert.ok(result.totalTokens > 0, "Provider should report a positive token count");
  });

  it("provider countTokens falls back to ESTIMATED when the API is unreachable", async () => {
    const { GeminiProvider } = await import("../../../src/providers/gemini/geminiProvider.ts");
    const broken = new GeminiProvider("gemini-broken", "AIza-invalid-key-for-countTokens-fallback-test-0000", {
      accountResourceId: "acct_gemini_broken",
      providerId: "gemini-broken",
      accountIdentifier: "gemini-broken",
      authenticationMethod: "api_key",
      policyStatus: "UNKNOWN",
      enabled: true,
      availableModels: ["gemini-2.5-flash"],
      quota: null,
      lastPolicyVerification: null,
    }, ["gemini-2.5-flash"]);
    const result = await broken.countTokens("Hello world");
    assert.equal(result.source, "ESTIMATED");
    assert.ok(result.totalTokens > 0, "Local estimator should still produce a count");
  });

  // -------------------------------------------------------------------------
  // Phase 4 G5 — deep live coverage (bounded: maxTokens 32-64, tiny prompts)
  // -------------------------------------------------------------------------

  it("streaming works end-to-end", { timeout: 60000 }, async () => {
    const events: string[] = [];
    const result = await provider.stream({
      taskId: "int_stream",
      nodeId: "ping",
      modelId: "gemini-2.5-flash",
      inputTokens: 10,
      outputTokens: 20,
      prompt: "Say exactly: ping",
      temperature: 0,
      maxTokens: 32,
    }, (event) => events.push(event.kind));

    assert.equal(result.success, true, `Stream failed: ${result.error?.message ?? ""}`);
    assert.ok(result.content.length > 0, "Stream should produce content");
    assert.ok(events.includes("delta"), "Stream should emit delta events");
    assert.ok(events.includes("finish"), "Stream should emit a finish event");
    assert.notEqual(result.finishReason, "error");
    assert.ok(result.usage.totalTokens > 0, "Stream should report token usage");
  });

  it("tool wire format is accepted", { timeout: 60000 }, async (t) => {
    const result = await provider.execute({
      taskId: "int_tool",
      nodeId: "ping",
      modelId: "gemini-2.5-flash",
      inputTokens: 10,
      outputTokens: 20,
      prompt: "You have one tool: math.evaluate. Call it to compute 2+2, then answer with the number 4.",
      temperature: 0,
      maxTokens: 64,
      tools: [EVALUATE_TOOL],
    });

    assert.equal(result.success, true, `Tool call failed: ${result.error?.message ?? ""}`);
    if (result.toolCalls && result.toolCalls.length > 0) {
      for (const call of result.toolCalls) {
        assert.equal(typeof call.name, "string");
        assert.ok(call.name.length > 0, "Tool call must have a name");
        assert.ok(call.arguments !== undefined, "Tool call must carry arguments");
      }
    } else {
      t.diagnostic("model did not invoke the tool — tool-loop live verification not exercised (model-dependent)");
    }
  });

  it("structured output schema is enforced", { timeout: 60000 }, async () => {
    const result = await provider.execute({
      taskId: "int_structured",
      nodeId: "ping",
      modelId: "gemini-2.5-flash",
      inputTokens: 10,
      outputTokens: 20,
      prompt: "Respond with a single JSON object only: {\"result\":\"ok\"}.",
      temperature: 0,
      maxTokens: 64,
      outputSchema: OUTPUT_SCHEMA,
    });

    assert.equal(result.success, true, `Structured call failed: ${result.error?.message ?? ""}`);
    const parsed = extractJsonObject(result.content);
    assert.ok(parsed, "Content should parse as JSON");
    const errors = validateJsonAgainstSchema(parsed, OUTPUT_SCHEMA);
    assert.equal(errors.length, 0, `Schema violations: ${JSON.stringify(errors)}`);
  });

  it("invalid model is classified, never UNKNOWN_ERROR", { timeout: 60000 }, async () => {
    const result = await provider.execute({
      taskId: "int_classify",
      nodeId: "ping",
      modelId: "nonexistent-model-verify-probe",
      inputTokens: 10,
      outputTokens: 20,
      prompt: "Say exactly: ping",
      temperature: 0,
      maxTokens: 32,
    });

    assert.equal(result.success, false, "Invalid model must fail");
    const code = result.error?.code;
    assert.ok(code, "Error must carry a classified code");
    assert.ok(
      ["MODEL_UNAVAILABLE", "INVALID_REQUEST", "AUTH_ERROR", "RATE_LIMIT", "RESOURCE_EXHAUSTED"].includes(code!),
      `Live error classification must map to a known class, got: ${code} (${result.error?.message ?? ""})`,
    );
    assert.notEqual(code, "UNKNOWN_ERROR", "Live provider errors must not leak through as UNKNOWN_ERROR");
  });

  it("executor reconciles quota through the live provider", { timeout: 90000 }, async (t) => {
    const outcome = await reconcileQuotaLive(provider, "gemini-2.5-flash", t);
    assert.equal(outcome.status, "completed", "Mission must complete through the live provider");
    assert.notEqual(outcome.after.capturedAt, outcome.before.capturedAt, "Quota snapshot must be refreshed");
    assert.ok(
      outcome.after.source === "api" || outcome.after.tpmRemaining < outcome.before.tpmRemaining,
      `Quota must be reconciled (header-driven or consumed): before ${outcome.before.tpmRemaining}, after ${outcome.after.tpmRemaining}, source ${outcome.after.source}`,
    );
  });
});
