import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createDefaultSkillRegistry,
  createDefaultToolRegistry,
  ToolExecutionBroker,
  TextTransformTool,
  SkillRegistry,
  ExecutableToolRegistry
} from "../src/core/skill.ts";
import type { ExecutionContext } from "../src/core/skill.ts";

test("SkillRegistry — registers default skills, validates duplication and lookup by capability", () => {
  const registry = createDefaultSkillRegistry();
  const list = registry.listSkills();

  assert.equal(list.length, 4, "Must register exactly 4 default skills.");

  const research = registry.getSkill("skill_research");
  assert.ok(research);
  assert.equal(research?.riskLevel, "medium");

  // Duplicate rejection
  assert.throws(() => {
    registry.registerSkill(research!);
  }, /is already registered/);

  // Lookup by capability
  const codingSkills = registry.findByCapability("coding");
  assert.equal(codingSkills.length, 1);
  assert.equal(codingSkills[0].id, "skill_coding");
});

test("ExecutableToolRegistry — registers default tools, validates duplication, malformed schemas", () => {
  const registry = createDefaultToolRegistry();
  const list = registry.listTools();

  assert.equal(list.length, 5, "Must register exactly 5 default safe tools.");

  const transformTool = registry.getTool("text.transform");
  assert.ok(transformTool);

  // Duplicate rejection
  assert.throws(() => {
    registry.registerTool(transformTool!);
  }, /is already registered/);

  // Malformed validation
  const emptyRegistry = new ExecutableToolRegistry();
  assert.throws(() => {
    emptyRegistry.registerTool({ id: "broken" } as any);
  }, /inputSchema is malformed/);
});

test("ToolExecutionBroker — TextTransformTool schema validation and execution", async () => {
  const registry = createDefaultToolRegistry();
  const broker = new ToolExecutionBroker(registry);
  const context: ExecutionContext = {
    taskId: "t_1",
    agentId: "test_agent",
    permissions: ["workspace.read", "workspace.write"]
  };

  // 1. Success uppercase
  const res1 = await broker.executeTool("text.transform", { text: "hello", operation: "uppercase" }, context);
  assert.equal(res1.success, true);
  assert.equal(res1.output, "HELLO");

  // 2. Success reverse
  const res2 = await broker.executeTool("text.transform", { text: "world", operation: "reverse" }, context);
  assert.equal(res2.success, true);
  assert.equal(res2.output, "dlrow");

  // 3. Schema failure (missing text field)
  const res3 = await broker.executeTool("text.transform", { operation: "uppercase" }, context);
  assert.equal(res3.success, false);
  assert.ok(res3.error?.includes("schema_validation_failed"));
});

test("ToolExecutionBroker — permission controls", async () => {
  const registry = createDefaultToolRegistry();
  const broker = new ToolExecutionBroker(registry);
  const unauthorizedContext: ExecutionContext = {
    taskId: "t_2",
    agentId: "test_agent",
    permissions: ["workspace.read"] // missing workspace.write
  };

  const res = await broker.executeTool("text.transform", { text: "hello", operation: "uppercase" }, unauthorizedContext);
  assert.equal(res.success, false);
  assert.ok(res.error?.includes("permission_denied"));
});

test("ToolExecutionBroker — high risk approval gating", async () => {
  const registry = createDefaultToolRegistry();
  // Register a mock high risk tool
  const mockHighRiskTool = {
    id: "danger.exec",
    name: "Danger Execute",
    description: "Dangerous operation.",
    version: "1.0.0",
    inputSchema: { type: "object", properties: {} },
    capabilities: ["danger"],
    riskLevel: "high" as const,
    permissions: [],
    execute: async () => ({ success: true, output: "Danger complete", metadata: {} })
  };
  registry.registerTool(mockHighRiskTool);

  const broker = new ToolExecutionBroker(registry);
  const contextNoApproval: ExecutionContext = {
    taskId: "t_3",
    agentId: "test_agent",
    permissions: [],
    approvals: {} // missing approvals for danger.exec
  };

  const res1 = await broker.executeTool("danger.exec", {}, contextNoApproval);
  assert.equal(res1.success, false);
  assert.ok(res1.error?.includes("approval_required"));

  const contextWithApproval: ExecutionContext = {
    taskId: "t_3",
    agentId: "test_agent",
    permissions: [],
    approvals: { "danger.exec": true }
  };

  const res2 = await broker.executeTool("danger.exec", {}, contextWithApproval);
  assert.equal(res2.success, true);
  assert.equal(res2.output, "Danger complete");
});
