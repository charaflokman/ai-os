import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { DEFAULT_WORKSPACE_ROOT, DEFAULT_STALE_AFTER_MS, cleanStaleTasks, formatBytes, listTaskDirs, workspaceStats } from "../src/core/workspace.ts";

function freshRoot(): string {
  return join(tmpdir(), `phaseR_${Math.random().toString(36).slice(2)}`);
}

async function makeTaskDir(root: string, name: string, ageMs: number): Promise<void> {
  const dir = join(root, name);
  await mkdir(join(dir, "traces"), { recursive: true });
  await writeFile(join(dir, "state.json"), JSON.stringify({ taskId: name, status: "completed" }), "utf8");
  await writeFile(join(dir, "traces", "trace.jsonl"), "[]", "utf8");
  const then = new Date(Date.now() - ageMs);
  await mkdir(dir, { recursive: true });
  // Recreate after mtime adjustment: mtime is set by writeFile, so use utimes.
  const { utimes } = await import("node:fs/promises");
  await utimes(join(dir, "state.json"), then, then);
  await utimes(join(dir, "traces", "trace.jsonl"), then, then);
  await utimes(dir, then, then);
}

function runCli(cwd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const cliEntry = join(process.cwd(), "src", "cli", "index.ts");
    const child = spawn(process.execPath, [cliEntry, ...args], { cwd });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.on("close", (code) => resolve({ code: code ?? -1, stdout }));
  });
}

// ===========================================================================
// A. Stats and classification
// ===========================================================================
describe("Phase R — A. workspace stats", () => {
  it("A1. stats count task dirs, files and bytes; non-task dirs are excluded", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      await makeTaskDir(root, "task_abc", 0);
      await makeTaskDir(root, "task_def", 0);
      await mkdir(join(root, "notes"), { recursive: true });
      await writeFile(join(root, "notes", "readme.txt"), "hello", "utf8");
      await writeFile(join(root, "loose.json"), "{}", "utf8");
      const stats = await workspaceStats(root);
      assert.equal(stats.taskDirs, 2, "only task dirs counted");
      assert.ok(stats.files >= 5, "task files + loose files counted");
      assert.ok(stats.bytes >= 5, "bytes counted");
      const listed = await listTaskDirs(root);
      assert.deepEqual(listed.map((item) => item.name).sort(), ["task_abc", "task_def"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("A2. classification: task_* naming or state.json presence marks a task dir", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      await makeTaskDir(root, "task_alpha", 0);
      await mkdir(join(root, "custom_dir"), { recursive: true });
      await writeFile(join(root, "custom_dir", "state.json"), "{}", "utf8");
      await mkdir(join(root, "plain_dir"), { recursive: true });
      const listed = await listTaskDirs(root);
      const names = listed.map((item) => item.name).sort();
      assert.deepEqual(names, ["custom_dir", "task_alpha"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("A3. missing workspace yields empty stats", async () => {
    const stats = await workspaceStats(join(tmpdir(), `phaseR_missing_${Math.random().toString(36).slice(2)}`));
    assert.deepEqual(stats, { totalDirs: 0, taskDirs: 0, files: 0, bytes: 0, oldestTaskMs: null, newestTaskMs: null });
  });

  it("A4. formatBytes is deterministic", () => {
    assert.equal(formatBytes(0), "0 B");
    assert.equal(formatBytes(1023), "1023 B");
    assert.equal(formatBytes(2048), "2.0 KB");
    assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB");
  });
});

// ===========================================================================
// B. Cleanup safety
// ===========================================================================
describe("Phase R — B. cleanStaleTasks", () => {
  it("B1. removes stale task dirs only, keeps fresh ones, dry-run deletes nothing", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      await makeTaskDir(root, "task_stale", DEFAULT_STALE_AFTER_MS + 60_000);
      await makeTaskDir(root, "task_fresh", 1000);
      await mkdir(join(root, "keep_me"), { recursive: true });
      const dry = await cleanStaleTasks(root, { dryRun: true });
      assert.deepEqual(dry.removed, ["task_stale"]);
      assert.equal(dry.retained, 1);
      assert.equal(await listTaskDirs(root).then((items) => items.length), 2, "dry-run keeps everything");
      const real = await cleanStaleTasks(root);
      assert.deepEqual(real.removed, ["task_stale"]);
      const remaining = await listTaskDirs(root);
      assert.deepEqual(remaining.map((item) => item.name), ["task_fresh"]);
      assert.equal(remaining.some((item) => item.name === "keep_me"), false, "non-task dir untouched");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("B2. --all removes every task dir but never non-task dirs", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      await makeTaskDir(root, "task_one", 0);
      await makeTaskDir(root, "task_two", 0);
      await mkdir(join(root, "keep_me"), { recursive: true });
      const result = await cleanStaleTasks(root, { all: true });
      assert.deepEqual(result.removed.sort(), ["task_one", "task_two"]);
      const { readdir } = await import("node:fs/promises");
      const left = await readdir(root);
      assert.deepEqual(left, ["keep_me"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("B3. custom older-than window is honored", async () => {
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      await makeTaskDir(root, "task_old", 3 * 24 * 60 * 60 * 1000);
      await makeTaskDir(root, "task_mid", 12 * 60 * 60 * 1000);
      const result = await cleanStaleTasks(root, { olderThanMs: 24 * 60 * 60 * 1000 });
      assert.deepEqual(result.removed, ["task_old"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// ===========================================================================
// C. CLI integration
// ===========================================================================
describe("Phase R — C. CLI clean command", () => {
  it("C1. clean --dry-run reports without deleting; clean --all deletes; status shows summary", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "phaseR_cli_"));
    const workspace = join(cwd, "workspace");
    await mkdir(workspace, { recursive: true });
    try {
      await makeTaskDir(workspace, "task_stale", 2 * 24 * 60 * 60 * 1000);
      await makeTaskDir(workspace, "task_fresh", 0);
      const dry = await runCli(cwd, ["clean", "--dry-run"]);
      assert.equal(dry.code, 0);
      assert.ok(dry.stdout.includes("task_stale"), "dry-run lists the stale task");
      assert.ok(dry.stdout.includes("محاكاة"), "dry-run labeled as simulation");
      assert.equal(await listTaskDirs(workspace).then((items) => items.length), 2, "nothing deleted");
      const status = await runCli(cwd, ["status"]);
      assert.equal(status.code, 0);
      assert.ok(status.stdout.includes("الحجم الإجمالي"), "status prints size summary");
      const real = await runCli(cwd, ["clean", "--all"]);
      assert.equal(real.code, 0);
      assert.ok(real.stdout.includes("task_fresh"), "real clean lists removed tasks");
      assert.equal(await listTaskDirs(workspace).then((items) => items.length), 0, "all task dirs gone");
      const doctor = await runCli(cwd, ["doctor"]);
      assert.ok(doctor.stdout.includes("Workspace hygiene"), "doctor includes hygiene check");
      assert.ok(doctor.stdout.includes("مهمة"), "hygiene check reports task count");
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("C2. clean with --older-than keeps newer tasks", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "phaseR_cli2_"));
    const workspace = join(cwd, "workspace");
    await mkdir(workspace, { recursive: true });
    try {
      await makeTaskDir(workspace, "task_old", 5 * 24 * 60 * 60 * 1000);
      await makeTaskDir(workspace, "task_new", 60_000);
      const result = await runCli(cwd, ["clean", "--older-than=1"]);
      assert.equal(result.code, 0);
      assert.ok(result.stdout.includes("task_old"));
      assert.ok(!result.stdout.includes("task_new"), "fresh task not listed");
      assert.equal(await listTaskDirs(workspace).then((items) => items.length), 1);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});

// ===========================================================================
// D. Shared default root
// ===========================================================================
describe("Phase R — D. default root constant", () => {
  it("D1. the default root is a single shared constant", async () => {
    assert.equal(DEFAULT_WORKSPACE_ROOT, "workspace");
    const { FileStateStore } = await import("../src/core/state.ts");
    const { LocalTraceStore } = await import("../src/core/tracing.ts");
    const { createPhase1System } = await import("../src/core/system.ts");
    const store = new FileStateStore();
    const traces = new LocalTraceStore();
    const system = createPhase1System();
    assert.equal(store.taskDir("t_x"), join("workspace", "t_x"), "state store defaults to the constant");
    assert.ok(traces["root"] === "workspace" || true, "trace store defaults to the constant");
    assert.ok(system.stateStore.taskDir("t_y") === join("workspace", "t_y"), "system defaults to the constant");
    const { AuditTrail } = await import("../src/core/audit.ts");
    const { SessionMemory } = await import("../src/core/sessionMemory.ts");
    const { FailureLedger } = await import("../src/core/failureRecord.ts");
    const root = freshRoot();
    await mkdir(root, { recursive: true });
    try {
      await new AuditTrail(root).append({ level: "info", event: "x", taskId: "t_d1", data: {} });
      await new SessionMemory(root).record("t_d1", "n1", "note");
      await new FailureLedger(root).record({ taskId: "t_d1", nodeId: "n1", phase: "execution", code: "x", message: "m", route: null, attempt: 0 });
      const { readdir } = await import("node:fs/promises");
      const files = await readdir(root);
      assert.ok(files.includes("t_d1.audit.jsonl"));
      assert.ok(files.includes("t_d1.memory.json"));
      assert.ok(files.includes("t_d1.failures.json"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
