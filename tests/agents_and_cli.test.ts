import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createPhase1System } from "../src/core/system.ts";
import { NaturalWritingAgent } from "../src/core/naturalWriting.ts";
import { runDoctor, renderDoctor } from "../src/core/doctor.ts";

// Phase 8 — F10: never touch the shared repo workspace; run against a
// throwaway per-run temp root instead.
const TEST_ROOT = join(tmpdir(), `aios_agents_cli_${process.pid}_${Math.random().toString(36).slice(2)}`);

/**
 * Phase 6 — doctor now validates workspace state (interrupted tasks, manifest).
 * Doctor tests must run against an isolated clean fixture, not the shared repo
 * workspace which other parallel suites intentionally pollute.
 */
async function doctorFixture(): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = join(tmpdir(), `aios_doctor_${Math.random().toString(36).slice(2)}`);
  await mkdir(join(root, "src", "cli"), { recursive: true });
  await mkdir(join(root, "private"), { recursive: true });
  await mkdir(join(root, "workspace"), { recursive: true });
  await writeFile(join(root, "package.json"), "{}\n", "utf8");
  await writeFile(join(root, "src", "cli", "index.ts"), "", "utf8");
  await writeFile(join(root, ".env.example"), "", "utf8");
  await writeFile(join(root, ".gitignore"), ".env\nprivate/\nworkspace/\n", "utf8");
  await writeFile(join(root, "private", "accounts.local.json"), `${JSON.stringify({ accounts: [] }, null, 2)}\n`, "utf8");
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("Natural Writing Agent - improves clarity, conciseness, and preserves facts", () => {
  const writer = new NaturalWritingAgent();
  const input = "due to the fact that we need to build this in order to finish, we will do this at this point in time.";
  const result = writer.improveText(input, { concise: true });

  assert.equal(result.factsPreserved, true);
  assert.equal(result.citationsPreserved, true);
  assert.ok(result.improvedText.includes("because"));
  assert.ok(result.improvedText.includes("to finish"));
  assert.ok(result.improvedText.includes("currently"));
});

test("Master & Executive Agents - supervise mission execution end-to-end", async () => {
  const system = createPhase1System(TEST_ROOT);
  const result = await system.master.executeMission({
    objective: "Draft an architecture review report",
    requiredOutput: "Structured document"
  });

  assert.equal(result.intake.complete, true);
  assert.ok(result.execution);
  assert.equal(result.execution.state.status, "completed");
  assert.ok(result.formattedStatus);
});

test("Doctor check - verifies local environment readiness in Arabic", async (t) => {
  const fixture = await doctorFixture();
  t.after(fixture.cleanup);
  const checks = await runDoctor(fixture.root);
  assert.ok(checks.length > 0);
  assert.ok(checks.every((c) => c.ok));

  const rendered = renderDoctor(checks);
  assert.ok(rendered.includes("AI OS Doctor"));
  assert.ok(rendered.includes("النظام جاهز للعمل محليا."));
});
