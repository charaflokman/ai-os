import { test } from "node:test";
import assert from "node:assert/strict";
import { HuggingFaceProvider, HuggingFaceDiscovery } from "../src/providers/huggingfaceProvider.ts";
import { PluginRegistry } from "../src/core/plugin.ts";
import type { PluginManifest } from "../src/core/plugin.ts";
import type { AccountResource, ModelCatalogEntry } from "../src/core/types.ts";

test("HuggingFaceDiscovery — discovers and normalizes model metadata offline & online formats", async () => {
  const discovery = new HuggingFaceDiscovery("hf_mock_token_abc");
  const models = await discovery.discoverModels("llama");

  assert.ok(models.length > 0, "Must return fallback or hub models.");
  const first = models[0];
  assert.ok(first.modelId);
  assert.ok(first.displayName);
  assert.ok(first.inferenceProvider);
  assert.ok(first.capabilities.includes("coding") || first.capabilities.includes("text-generation") || first.capabilities.includes("text_processing"));
});

test("HuggingFaceProvider — initializes correctly, lists models and completes execute request", async () => {
  const account: AccountResource = {
    accountResourceId: "acct_hf_test",
    providerId: "huggingface",
    accountIdentifier: "hf-test-user",
    authenticationMethod: "api_key",
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: ["meta-llama/Llama-3-8b-instruct"],
    quota: null,
    lastPolicyVerification: null,
  };
  const models: ModelCatalogEntry[] = [
    {
      modelId: "meta-llama/Llama-3-8b-instruct",
      providerId: "huggingface",
      providerKind: "future",
      displayName: "Llama-3-8b-instruct",
      taskTypes: ["text-generation"],
      contextWindowTokens: 8192,
      supports: { tools: false, structuredOutput: false, vision: false, citations: false, code: true },
      inputCostPerMillion: 0.0,
      outputCostPerMillion: 0.0,
      latencyMs: 100,
      qualityScore: 0.7,
      reliabilityScore: 0.9,
      policyStatus: "ALLOWED",
      available: true,
    }
  ];

  const provider = new HuggingFaceProvider("huggingface", "hf_valid_token", account, models);
  assert.equal(provider.providerId, "huggingface");
  assert.equal(provider.listModels().length, 1);

  // Error Classification
  assert.equal(provider.classifyError(new Error("401 Unauthorized")), "AUTH_ERROR");
  assert.equal(provider.classifyError(new Error("429 Too Many Requests")), "RATE_LIMIT");
  assert.equal(provider.classifyError(new Error("503 Model Loading")), "MODEL_UNAVAILABLE");

  // execute mock without HF_TOKEN (returns AUTH_ERROR when token is null, but here we supplied "hf_valid_token")
  // Let's test execution when token is missing:
  const emptyProvider = new HuggingFaceProvider("huggingface", null, account, models);
  const executionRes = await emptyProvider.execute({
    taskId: "t_1",
    nodeId: "n_1",
    modelId: "meta-llama/Llama-3-8b-instruct",
    inputTokens: 10,
    outputTokens: 10,
    prompt: "Hello",
  });
  assert.equal(executionRes.success, false);
  assert.equal(executionRes.error?.code, "AUTH_ERROR");
});

test("PluginRegistry — validates manifest constraints and filters unauthorized permissions", () => {
  const registry = new PluginRegistry(["workspace.read", "workspace.write"]);

  const validManifest: PluginManifest = {
    id: "plugin_cleaner",
    name: "Clean Workspace Plugin",
    version: "1.0.0",
    author: "AI OS",
    description: "Cleans temporary directories.",
    minimumAiOsVersion: "0.1.0",
    providedSkills: ["skill_cleaning"],
    providedTools: ["tool_clean_temp"],
    permissions: ["workspace.write"],
    providerIntegrations: [],
    compatibilityConstraints: {},
  };

  // 1. Success registration
  const plugin = registry.registerPlugin(validManifest);
  assert.ok(plugin);
  assert.equal(plugin.manifest.id, "plugin_cleaner");

  // 2. Duplicate rejection
  assert.throws(() => {
    registry.registerPlugin(validManifest);
  }, /is already registered/);

  // 3. Security Gate: Reject unauthorized permission
  const badManifest: PluginManifest = {
    ...validManifest,
    id: "plugin_hacker",
    permissions: ["process.execute"] // not allowed in registry constructor allowlist
  };
  assert.throws(() => {
    registry.registerPlugin(badManifest);
  }, /Unauthorized permission requested/);

  // 4. Invalid ID format
  const malformedManifest: PluginManifest = {
    ...validManifest,
    id: "hacker" // missing plugin_ prefix
  };
  assert.throws(() => {
    registry.registerPlugin(malformedManifest);
  }, /Invalid or malformed plugin ID/);
});
