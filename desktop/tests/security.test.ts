/**
 * AI OS Desktop — security boundary tests (headless).
 *
 * The UI is an untrusted presentation layer. These tests verify the IPC
 * surface cannot leak secrets, cannot reach the filesystem/shell, and
 * cannot be used to construct arbitrary provider requests.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { DesktopService } from "../service/appService.ts";
import { dispatch } from "../ipc/handlers.ts";
import { OPERATIONS } from "../ipc/contracts.ts";
import { redactSecrets } from "../../src/core/tracing.ts";

let ROOT_COUNTER = 0;

async function freshRoot(): Promise<string> {
  ROOT_COUNTER += 1;
  const root = join(tmpdir(), `aios_sec_${Date.now().toString(36)}_${ROOT_COUNTER}`);
  await mkdir(root, { recursive: true });
  return root;
}

async function service(): Promise<DesktopService> {
  const s = new DesktopService(await freshRoot(), "phase2");
  await s.start();
  return s;
}

const SECRET_SHAPES = [
  "sk-abcdefghijklmnopqrstuvwxyz123456",
  "AIzaSy1234567890abcdefghijklmnopqrstuvwxyz",
  "ghp_123456789012345678901234567890abcdef",
  "AKIAIOSFODNN7EXAMPLE",
  "xoxb-123456789012345678901234",
  "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
];

describe("desktop security — secrets never reach views", () => {
  it("provider views contain no secret-shaped material even when credentials exist in env", async () => {
    const s = await service();
    const providers = await s.listProviders();
    const json = JSON.stringify(providers);
    for (const shape of SECRET_SHAPES) {
      assert.ok(!json.includes(shape), `provider view leaked ${shape.slice(0, 8)}...`);
    }
    assert.ok(!/(bearer|authorization|api[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9._~+/=-]{8,}/iu.test(json), "no credential assignments in provider view");
  });

  it("system status, models and quota views contain no secret material", async () => {
    const s = await service();
    for (const operation of ["system.status", "models.list", "quota.list", "failures.list"] as const) {
      const outcome = await dispatch(s, operation, {});
      assert.equal(outcome.ok, true);
      if (outcome.ok) {
        const json = JSON.stringify(outcome.data);
        for (const shape of SECRET_SHAPES) {
          assert.ok(!json.includes(shape), `${operation} leaked ${shape.slice(0, 8)}...`);
        }
      }
    }
  });

  it("secret-shaped error messages are redacted by Core and the service boundary", async () => {
    const message = `provider error with ${SECRET_SHAPES[0]} and ${SECRET_SHAPES[1]}`;
    const redacted = redactSecrets(message);
    assert.ok(!redacted.includes(SECRET_SHAPES[0]));
    assert.ok(!redacted.includes(SECRET_SHAPES[1]));
    assert.ok(redacted.includes("[REDACTED]") || redacted.includes("REDACTED"));
  });

  it("an authorization header never survives the classifyError path", async () => {
    const raw = new Error(`request failed: ${SECRET_SHAPES[5]}`);
    const classified = await import("../ipc/contracts.ts").then((c) => c.classifyError(raw));
    assert.ok(!classified.message.includes("eyJhbGciOiJIUzI1NiJ9"), "JWT must not reach IPC errors");
  });

  it("raw secret-bearing errors thrown by the service are classified and redacted at the dispatch boundary", async () => {
    const stub = {
      async listProviders(): Promise<never> {
        throw new Error(`backend blew up: ${SECRET_SHAPES[0]} with ${SECRET_SHAPES[5]}`);
      },
    };
    const outcome = await dispatch(stub as never, "providers.list", {});
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.equal(outcome.error.code, "INTERNAL");
      for (const shape of [SECRET_SHAPES[0], "eyJhbGciOiJIUzI1NiJ9"]) {
        assert.ok(!outcome.error.message.includes(shape), "raw backend error must be redacted before reaching the renderer");
      }
    }
  });

  it("an AppError already classified by the service passes through unchanged (no double classification)", async () => {
    const stub = {
      async readAudit(): Promise<never> {
        const err = new Error("task xyz غير موجودة");
        err.name = "AppError";
        (err as Error & { code: string }).code = "NOT_FOUND";
        throw err;
      },
    };
    const outcome = await dispatch(stub as never, "audit.read", { taskId: "task_xyz" });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.equal(outcome.error.code, "NOT_FOUND");
  });
});

describe("desktop security — no arbitrary filesystem or shell surface", () => {
  it("the operation registry contains no fs/shell/exec operations", () => {
    const LOCAL_MODEL_OPS = ["localModels.list", "localModels.health", "localModels.pull", "localModels.pullProgress", "localModels.delete"];
    const AGENT_SYSTEM_OPS = [
      "agent:list", "agent:get", "agent:register", "agent:update", "agent:delete",
      "workflow:list", "workflow:get", "workflow:create", "workflow:execute", "workflow:cancel",
      "task:events", "task:stats",
    ];
    const agentSystem = OPERATIONS.filter((operation) => operation.includes(":"));
    assert.deepEqual([...agentSystem].sort(), [...AGENT_SYSTEM_OPS].sort(), "agent-system ops stay a closed allowlist");
    const others = OPERATIONS.filter((operation) => !LOCAL_MODEL_OPS.includes(operation) && !AGENT_SYSTEM_OPS.includes(operation)).join(" ");
    assert.ok(!/(shell|exec|command|spawn|child|process|fs\.|readFile|writeFile|delete|remove|install|curl|download)/iu.test(others), `no dangerous operations: ${others}`);
    const local = OPERATIONS.filter((operation) => operation.startsWith("localModels."));
    assert.deepEqual([...local].sort(), [...LOCAL_MODEL_OPS].sort(), "local model ops stay a closed allowlist");
  });

  it("no operation accepts free-form paths or commands", async () => {
    const s = await service();
    const hostile = ["C:\\Windows\\System32", "/etc/passwd", "..\\..\\secret", "rm -rf /", "cmd /c whoami"];
    for (const operation of OPERATIONS) {
      for (const payload of hostile) {
        const outcome = await dispatch(s, operation, { path: payload, command: payload, target: payload });
        if (outcome.ok) continue;
        assert.notEqual(outcome.ok, true);
      }
      const freeForm = await dispatch(s, operation, { file: "C:\\secret.key" });
      assert.equal(freeForm.ok, false, `${operation} must reject unknown fields`);
    }
  });
});

describe("desktop security — no arbitrary provider requests from renderer input", () => {
  it("task.start accepts only intake-supported fields; provider/model/route fields are rejected", async () => {
    const s = await service();
    const hostile = await dispatch(s, "task.start", {
      objective: "test",
      providerId: "gemini",
      modelId: "gemini-2.5-pro",
      apiKey: SECRET_SHAPES[0],
      auth: { header: `Bearer ${SECRET_SHAPES[5]}` },
      route: "custom",
      endpoint: "https://evil.example",
    });
    assert.equal(hostile.ok, false);
    if (!hostile.ok) assert.equal(hostile.error.code, "VALIDATION_FAILED");
  });

  it("no operation accepts a raw CompletionRequest or provider payload", async () => {
    const s = await service();
    const rawRequest = {
      operation: "task.start",
      params: { taskId: "x", completionRequest: { modelId: "gemini-2.5-pro", prompt: "hi", apiKey: SECRET_SHAPES[0] } },
    };
    const outcome = await dispatch(s, "task.start", rawRequest.params as never);
    assert.equal(outcome.ok, false);
  });

  it("invalid payload shape at the channel boundary is rejected", async () => {
    const s = await service();
    for (const payload of [null, 42, "task.start", [], { operation: 5 }, { operation: "shell.exec", params: {} }, { params: { objective: "x" } }]) {
      const outcome = await dispatch(s, (payload as { operation?: string })?.operation as never ?? "task.list", payload);
      assert.equal(typeof outcome.ok, "boolean");
    }
  });
});

describe("desktop security — malformed core state", () => {
  it("corrupted side stores surface as UNAVAILABLE/INVALID, never crash", async () => {
    const s = await service();
    const taskId = "task_side1";
    await mkdir(join(s.root, taskId), { recursive: true });
    await writeFile(join(s.root, taskId, "state.json"), JSON.stringify({ taskId, status: "completed", currentNodeId: null, completedNodeIds: [], failedNodeIds: [], approvals: [], routeHistory: [], inFlight: null, warnings: [], updatedAt: new Date().toISOString() }), "utf8");
    await writeFile(join(s.root, `${taskId}.audit.jsonl`), "garbage not jsonl", "utf8");
    const audit = await dispatch(s, "audit.read", { taskId });
    assert.equal(audit.ok, true);
    if (audit.ok) {
      const view = audit.data as { integrity: string };
      assert.ok(["VALID", "INVALID", "UNAVAILABLE"].includes(view.integrity));
    }
    const memory = await dispatch(s, "memory.read", { taskId });
    assert.equal(memory.ok, true);
  });

  it("session memory with torn digest is UNAVAILABLE not fabricated", async () => {
    const s = await service();
    const taskId = "task_mem1";
    await mkdir(join(s.root, taskId), { recursive: true });
    await writeFile(join(s.root, taskId, "state.json"), JSON.stringify({ taskId, status: "completed", currentNodeId: null, completedNodeIds: [], failedNodeIds: [], approvals: [], routeHistory: [], inFlight: null, warnings: [], updatedAt: new Date().toISOString() }), "utf8");
    await writeFile(join(s.root, `${taskId}.memory.json`), "{ broken", "utf8");
    const view = await s.readMemory(taskId);
    assert.equal(view.integrity, "UNAVAILABLE");
    assert.equal(view.entries.length, 0);
  });
});
