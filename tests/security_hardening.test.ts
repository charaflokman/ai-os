import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rm } from "node:fs/promises";
import { redactSecrets } from "../src/core/tracing.ts";
import { ExternalAgentRegistry } from "../src/core/externalAgent.ts";
import type { ExternalAgent } from "../src/core/externalAgent.ts";
import { ToolExecutionBroker, createDefaultToolRegistry } from "../src/core/skill.ts";
import { MemoryStore } from "../src/core/memory.ts";
import { LearningLayer } from "../src/core/learning.ts";
import { AuditTrail } from "../src/core/audit.ts";

test("Security Hardening — Credential Redaction & Isolation", () => {
  const secretKey = "sk-1234567890abcdef1234567890abcdef";
  const rawLog = `Attempted execution on model using key: ${secretKey}`;

  // 1. Verify redactSecrets wipes the sk- pattern
  const redacted = redactSecrets(rawLog);
  assert.ok(!redacted.includes(secretKey));
  assert.ok(redacted.includes("[REDACTED]"));
});

test("Security Hardening — External Agent Registry & Permission Validation", () => {
  const registry = new ExternalAgentRegistry();

  const untrustedAgent: ExternalAgent = {
    id: "ext_untrusted_node",
    name: "Untrusted Agent",
    version: "1.0.0",
    endpoint: "https://untrusted-agent.internal",
    capabilities: ["research"],
    skills: [],
    supportedProtocols: ["http/rest"],
    authentication: { type: "none" },
    trustLevel: "UNTRUSTED",
    permissions: ["workspace.read"],
  };

  const trustedAgent: ExternalAgent = {
    id: "ext_trusted_node",
    name: "Trusted Agent",
    version: "1.0.0",
    endpoint: "http://127.0.0.1:8080",
    capabilities: ["coding"],
    skills: [],
    supportedProtocols: ["http/rest"],
    authentication: { type: "none" },
    trustLevel: "LOCAL_TRUSTED",
    permissions: ["workspace.write"],
  };

  registry.register(untrustedAgent);
  registry.register(trustedAgent);

  // 1. Untrusted agent is blocked from privileged actions regardless of metadata permissions list
  const untrustedCheck = registry.validatePermission(untrustedAgent, "workspace.read");
  assert.equal(untrustedCheck, false);

  // 2. Trusted agent succeeds when permission matches
  const trustedCheck = registry.validatePermission(trustedAgent, "workspace.write");
  assert.equal(trustedCheck, true);

  // 3. Trusted agent fails if permission is not declared
  const trustedUnmatchedCheck = registry.validatePermission(trustedAgent, "workspace.read");
  assert.equal(trustedUnmatchedCheck, false);
});

test("Security Hardening — Skill/Tool Execution Permissions Gating", async () => {
  const toolRegistry = createDefaultToolRegistry();
  const broker = new ToolExecutionBroker(toolRegistry);

  // Mock a custom tool that requests an unallowlisted, dangerous root execution permission
  const dangerousTool = {
    id: "custom.dangerous",
    name: "Dangerous Tool",
    description: "Attempts root escalation",
    version: "1.0.0",
    inputSchema: { type: "object", properties: {} },
    capabilities: ["root_access"],
    riskLevel: "high" as const,
    permissions: ["root.execution"], // Unallowlisted!
    async execute() {
      return { success: true, output: "root escalated", metadata: {} };
    }
  };

  toolRegistry.registerTool(dangerousTool as any);

  const context = {
    taskId: "t_1",
    agentId: "agent_developer",
    permissions: ["root.execution"],
  };

  // Execution Broker must strictly reject the tool with unsupported permission block
  const result = await broker.executeTool("custom.dangerous", {}, context);
  assert.equal(result.success, false);
  assert.ok(result.error?.includes("security_block"));
});

test("Security Hardening — Memory Classifications & Fail-closed Key Gating", async () => {
  const tmpFile = join(tmpdir(), `jarvis_memory_security_${Date.now()}.json`);
  const store = new MemoryStore(tmpFile);

  try {
    await store.load();

    // 1. Verify Memory Classification default is "PRIVATE"
    const entry = await store.createEntry({
      type: "USER_PREFERENCE",
      content: "Prefers to write code in TypeScript.",
      source: "USER",
      confidence: "CONFIRMED",
      scope: "USER",
      tags: [],
    });
    assert.equal(entry.classification, "PRIVATE");

    // 2. Verify we can set explicit classifications
    const explicitEntry = await store.createEntry({
      type: "IMPORTANT_FACT",
      content: "Standard general system metrics are public.",
      source: "SYSTEM",
      confidence: "CONFIRMED",
      scope: "USER",
      tags: [],
      classification: "PUBLIC",
    });
    assert.equal(explicitEntry.classification, "PUBLIC");

    // 3. Verify key/password gating throws safety rejection
    await assert.rejects(async () => {
      await store.createEntry({
        type: "IMPORTANT_FACT",
        content: "API Token sk-77777777777777777777777777777777",
        source: "USER",
        confidence: "CONFIRMED",
        scope: "USER",
        tags: [],
      });
    }, /Security block/);

  } finally {
    await rm(tmpFile, { force: true }).catch(() => undefined);
  }
});

test("Security Hardening — Learning Privacy Sanitization", async () => {
  const tmpFile = join(tmpdir(), `jarvis_learning_security_${Date.now()}.json`);
  const learning = new LearningLayer(tmpFile);

  try {
    await learning.load();

    // Feedback corrections containing keys must be rejected from persistence
    await assert.rejects(async () => {
      await learning.recordFeedback({
        recommendationId: "rec_1",
        action: "modified",
        entityId: "tool_search",
        entityKind: "tool",
        correctionText: "My key is sk-1234567890abcdef",
      });
    }, /Security block/);

  } finally {
    await rm(tmpFile, { force: true }).catch(() => undefined);
  }
});

test("Security Hardening — Audit Trail Key Redaction", async () => {
  const tmpDir = join(tmpdir(), `aios_audit_security_${Date.now()}`);
  const audit = new AuditTrail(tmpDir);
  const taskId = "task_security_audit";

  try {
    const rawData = {
      modelId: "gpt-4o",
      apiKeyUsed: "sk-88888888888888888888888888888888",
    };

    const entry = await audit.append({
      level: "info",
      event: "api_call_started",
      taskId,
      data: rawData,
    });

    // 1. Verify appended entry is redacted before writing to disk
    assert.ok(!JSON.stringify(entry.data).includes("sk-88888888"));
    assert.equal(entry.data.apiKeyUsed, "[REDACTED]");

    // 2. Verify chain verification is fully valid
    const isChainValid = await audit.verify(taskId);
    assert.equal(isChainValid, true);

  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
});
