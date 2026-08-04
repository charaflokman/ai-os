/**
 * AI OS Desktop — IPC layer tests (headless).
 *
 * The dispatch table is pure: validation, typed outputs and error
 * classification are verified without Electron. Malformed IPC input is
 * rejected before any Core call; outputs never contain secret material.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { DesktopService } from "../service/appService.ts";
import { dispatch, parseInvokePayload, IPC_CHANNEL } from "../ipc/handlers.ts";
import { validateParams } from "../ipc/validate.ts";
import { OPERATIONS } from "../ipc/contracts.ts";

let ROOT_COUNTER = 0;

async function freshRoot(): Promise<string> {
  ROOT_COUNTER += 1;
  const root = join(tmpdir(), `aios_ipc_${Date.now().toString(36)}_${ROOT_COUNTER}`);
  await mkdir(root, { recursive: true });
  return root;
}

async function service(): Promise<DesktopService> {
  const s = new DesktopService(await freshRoot(), "phase1");
  await s.start();
  return s;
}

describe("desktop IPC — validation", () => {
  it("rejects non-object params", async () => {
    const s = await service();
    for (const bad of ["x", 42, true, [1, 2], null]) {
      const outcome = await dispatch(s, "task.get", bad);
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.error.code, "VALIDATION_FAILED");
    }
  });

  it("rejects unknown fields on every operation", async () => {
    const s = await service();
    for (const operation of OPERATIONS) {
      const outcome = await dispatch(s, operation, { definitelyNotAField: 1 });
      assert.equal(outcome.ok, false, `${operation} must reject unknown fields`);
      if (!outcome.ok) assert.equal(outcome.error.code, "VALIDATION_FAILED");
    }
  });

  it("rejects wrong types", async () => {
    const s = await service();
    const cases: Array<[string, unknown]> = [
      ["task.create", { objective: 42 }],
      ["task.get", { taskId: 7 }],
      ["task.create", { successCriteria: "not an array" }],
      ["audit.read", { limit: "many" }],
      ["memory.read", { taskId: { nested: true } }],
      ["doctor.run", { strict: "yes" }],
    ];
    for (const [operation, params] of cases) {
      const outcome = await dispatch(s, operation as never, params);
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.error.code, "VALIDATION_FAILED");
    }
  });

  it("rejects oversized strings and arrays", async () => {
    const s = await service();
    const big = "x".repeat(4001);
    const outcome = await dispatch(s, "task.create", { objective: big });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.equal(outcome.error.code, "VALIDATION_FAILED");
    const many = Array.from({ length: 21 }, (_, i) => `item${i}`);
    const outcome2 = await dispatch(s, "task.create", { objective: "ok", constraints: many });
    assert.equal(outcome2.ok, false);
  });

  it("rejects invalid taskIds", async () => {
    const s = await service();
    for (const bad of ["", "has space", "a".repeat(81), "../escape", "task/x", "task;rm"]) {
      const outcome = await dispatch(s, "task.get", { taskId: bad });
      assert.equal(outcome.ok, false, `taskId ${JSON.stringify(bad)} must be rejected`);
    }
  });

  it("rejects task.create without an objective", async () => {
    const s = await service();
    const outcome = await dispatch(s, "task.create", {});
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.equal(outcome.error.code, "VALIDATION_FAILED");
  });

  it("rejects local model ops without a valid name and unknown fields", async () => {
    const s = await service();
    for (const operation of ["localModels.pull", "localModels.pullProgress", "localModels.delete"] as const) {
      for (const bad of [{}, { name: "" }, { name: "a".repeat(81) }, { name: 7 }]) {
        const outcome = await dispatch(s, operation, bad);
        assert.equal(outcome.ok, false, `${operation} must reject ${JSON.stringify(bad)}`);
        if (!outcome.ok) assert.equal(outcome.error.code, "VALIDATION_FAILED");
      }
      const extra = await dispatch(s, operation, { name: "llama3.3", extra: 1 });
      assert.equal(extra.ok, false, `${operation} must reject unknown fields`);
    }
  });

  it("rejects agent system ops with unknown fields and invalid IDs", async () => {
    const s = await service();
    // agent:list/get/register/update/delete
    const agentOps = ["agent:list", "agent:get", "agent:register", "agent:update", "agent:delete"];
    for (const operation of agentOps) {
      const extra = await dispatch(s, operation, { extra: 1 });
      assert.equal(extra.ok, false, `${operation} must reject unknown fields`);
    }
    // agentId validation
    for (const bad of ["", "a".repeat(81), "has space", "../escape"]) {
      const outcome = await dispatch(s, "agent:get", { agentId: bad });
      assert.equal(outcome.ok, false, `agent:get must reject agentId ${JSON.stringify(bad)}`);
    }
    // register validation
    const badRegister = [
      { name: "", model: "x" }, // missing name
      { name: "x", model: "" }, // missing model
      { name: "x".repeat(121), model: "m" }, // name too long
      { name: "x", model: "m".repeat(101) }, // model too long
      { name: "x", model: "m", temperature: 3 }, // temperature out of range
      { name: "x", model: "m", contextWindow: 0 }, // contextWindow too small
      { name: "x", model: "m", maxTokens: 1000001 }, // maxTokens too large
      { name: "x", model: "m", skills: "a".repeat(501) }, // skills too long
    ];
    for (const params of badRegister) {
      const outcome = await dispatch(s, "agent:register", params);
      assert.equal(outcome.ok, false, `agent:register must reject ${JSON.stringify(params)}`);
    }
    // workflow validation
    const workflowOps = ["workflow:list", "workflow:get", "workflow:create", "workflow:execute", "workflow:cancel"];
    for (const operation of workflowOps) {
      const extra = await dispatch(s, operation, { extra: 1 });
      assert.equal(extra.ok, false, `${operation} must reject unknown fields`);
    }
    // workflowId validation
    for (const bad of ["", "a".repeat(81), "has space"]) {
      const outcome = await dispatch(s, "workflow:get", { workflowId: bad });
      assert.equal(outcome.ok, false, `workflow:get must reject workflowId ${JSON.stringify(bad)}`);
    }
    // workflow:create step validation
    const badWorkflow = [
      { name: "w", steps: [] }, // empty steps
      { name: "w", steps: [{ stepId: "", agentId: "a", title: "t", task: "x" }] }, // empty stepId
      { name: "w", steps: [{ stepId: "s", agentId: "a".repeat(81), title: "t", task: "x" }] }, // agentId too long
      { name: "w", steps: [{ stepId: "s", agentId: "a", title: "x".repeat(301), task: "x" }] }, // title too long
      { name: "w", steps: [{ stepId: "s", agentId: "a", title: "t", task: "x".repeat(2001) }] }, // task too long
      { name: "w", steps: [{ stepId: "s", agentId: "a", title: "t", task: "x", dependsOn: ["a".repeat(41)] }] }, // dependsOn item too long
      { name: "w", steps: [{ stepId: "s", agentId: "a", title: "t", task: "x", kind: "invalid" }] }, // invalid kind
      { name: "w", steps: [{ stepId: "s", agentId: "a", title: "t", task: "x", maxRetries: 21 }] }, // maxRetries too large
    ];
    for (const params of badWorkflow) {
      const outcome = await dispatch(s, "workflow:create", params);
      assert.equal(outcome.ok, false, `workflow:create must reject ${JSON.stringify(params)}`);
    }
    // task:events / task:stats
    for (const operation of ["task:events", "task:stats"] as const) {
      const extra = await dispatch(s, operation, { extra: 1 });
      assert.equal(extra.ok, false, `${operation} must reject unknown fields`);
    }
    // task:events taskId validation
    for (const bad of ["a".repeat(81), "has space"]) {
      const outcome = await dispatch(s, "task:events", { taskId: bad });
      assert.equal(outcome.ok, false, `task:events must reject taskId ${JSON.stringify(bad)}`);
    }
  });
});

describe("desktop IPC — allowed operations", () => {
  it("every declared operation dispatches successfully with valid params", async () => {
    const s = await service();
    const valid: Array<[string, unknown]> = [
      ["app.info", {}],
      ["system.status", {}],
      ["task.create", { objective: "اكتب ملخصا قصيرا عن اختبارات IPC" }],
      ["task.list", {}],
      ["providers.list", {}],
      ["models.list", {}],
      ["quota.list", {}],
      ["audit.read", {}],
      ["failures.list", {}],
      ["doctor.run", {}],
      ["task.get", { taskId: "task_nonexistent_1" }],
      ["localModels.list", {}],
      ["localModels.health", {}],
      ["localModels.pull", { name: "aios-test-nonexistent-model" }],
      ["localModels.pullProgress", { name: "aios-test-nonexistent-model" }],
      ["localModels.delete", { name: "aios-test-nonexistent-model" }],
      ["agent:list", {}],
      ["agent:get", { agentId: "agent_nonexistent" }],
      ["agent:register", { name: "Test Agent", model: "gemini-2.5-pro", role: "custom" }],
      ["agent:update", { agentId: "agent_nonexistent", enabled: false }],
      ["agent:delete", { agentId: "agent_nonexistent" }],
      ["workflow:list", {}],
      ["workflow:get", { workflowId: "workflow_nonexistent" }],
      ["workflow:create", { name: "Test", steps: [{ stepId: "s1", agentId: "agent_nonexistent", title: "Step 1", task: "Do something" }] }],
      ["workflow:execute", { workflowId: "workflow_nonexistent" }],
      ["workflow:cancel", { workflowId: "workflow_nonexistent" }],
      ["task:events", {}],
      ["task:events", { taskId: "task_nonexistent" }],
      ["task:stats", {}],
    ];
    for (const [operation, params] of valid) {
      const outcome = await dispatch(s, operation as never, params);
      assert.equal(outcome.ok, true, `${operation} must succeed: ${JSON.stringify(outcome)}`);
      if (outcome.ok) assert.ok(outcome.data !== undefined);
    }
  });

  it("task lifecycle over IPC: create -> start -> get -> audit", async () => {
    const s = await service();
    const created = await dispatch(s, "task.create", { objective: "اكتب ملخصا قصيرا عن اختبارات المنظومة" });
    assert.equal(created.ok, true);
    const mission = created.ok ? (created.data as { mission: { taskId: string } }) : null;
    assert.ok(mission?.mission.taskId);
    const started = await dispatch(s, "task.start", { objective: "اكتب ملخصا قصيرا عن اختبارات المنظومة" });
    assert.equal(started.ok, true);
    const taskId = started.ok ? (started.data as { taskId: string }).taskId : "";
    const detail = await dispatch(s, "task.get", { taskId });
    assert.equal(detail.ok, true);
    if (detail.ok) {
      const data = detail.data as { state: { status: string } };
      assert.equal(data.state.status, "completed");
    }
    const audit = await dispatch(s, "audit.read", { taskId });
    assert.equal(audit.ok, true);
  });

  it("malformed Core response surfaces as classified error, never crashes the dispatcher", async () => {
    const s = await service();
    const taskId = "task_corrupt2";
    await import("node:fs/promises").then((fs) => fs.mkdir(join(s.root, taskId), { recursive: true }));
    await import("node:fs/promises").then((fs) => fs.writeFile(join(s.root, taskId, "state.json"), "corrupt{", "utf8"));
    const outcome = await dispatch(s, "task.get", { taskId });
    assert.equal(outcome.ok, true, "corrupted state must not crash IPC (returns corrupted detail)");
    if (outcome.ok) {
      assert.equal((outcome.data as { corrupted: boolean }).corrupted, true);
    }
  });
});

describe("desktop IPC — error classification", () => {
  it("NOT_FOUND for missing task in audit.read", async () => {
    const s = await service();
    const outcome = await dispatch(s, "audit.read", { taskId: "task_gone_1" });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.equal(outcome.error.code, "NOT_FOUND");
      assert.ok(outcome.error.message.length > 0);
    }
  });

  it("redaction: secret-shaped error messages never reach IPC output", async () => {
    const s = await service();
    const outcome = await dispatch(s, "doctor.run", {});
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      const json = JSON.stringify(outcome.data);
      assert.ok(!/(sk-[A-Za-z0-9]{8,}|AIza[0-9A-Za-z]{8,}|-----BEGIN)/u.test(json), "no secret shapes in doctor output");
    }
  });
});

describe("desktop IPC — channel wiring", () => {
  it("the IPC channel constant is the single wiring point", () => {
    assert.equal(IPC_CHANNEL, "aios:invoke");
  });

  it("validateParams rejects ops not in the registry", () => {
    assert.throws(() => validateParams("shell.exec" as never, {}));
  });

  it("parseInvokePayload accepts only allowlisted operations with object payloads", () => {
    for (const operation of OPERATIONS) {
      const parsed = parseInvokePayload({ operation, params: {} });
      assert.ok(parsed, `${operation} must be accepted`);
      assert.equal(parsed!.operation, operation);
    }
  });

  it("parseInvokePayload rejects unknown operations and malformed payloads", () => {
    const rejected: unknown[] = [
      null,
      42,
      "task.list",
      [],
      [1, 2],
      { operation: 5 },
      { operation: "shell.exec", params: {} },
      { operation: "task.list2", params: {} },
      { params: { objective: "x" } },
      { operation: "task.list", params: {} },
    ];
    for (const payload of rejected.slice(0, 9)) {
      assert.equal(parseInvokePayload(payload), null, `payload ${JSON.stringify(payload)} must be rejected`);
    }
    assert.ok(parseInvokePayload(rejected[9]));
  });

  it("the boundary parser and the validate registry cannot drift apart", () => {
    const parsed = parseInvokePayload({ operation: "task.start", params: { objective: "x" } });
    assert.ok(parsed);
    assert.ok(OPERATIONS.includes(parsed!.operation));
  });
});
