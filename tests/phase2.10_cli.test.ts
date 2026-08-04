import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { runDoctor, renderDoctor } from "../src/core/doctor.ts";
import { KNOWN_CREDENTIAL_ENV_NAMES } from "../src/core/credentialResolver.ts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = join(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "");
const FAKE_OPENAI_KEY = "sk-doctor-secret-1234567890123456789012345678";

async function cli(args: string[], env: Record<string, string | undefined> = {}, cwd: string = REPO_ROOT): Promise<{ stdout: string; code: number }> {
  const clean: Record<string, string> = {};
  for (const name of KNOWN_CREDENTIAL_ENV_NAMES) {
    if (process.env[name] !== undefined && env[name] === undefined) clean[name] = process.env[name]!;
  }
  try {
    const { stdout } = await execFileAsync(process.execPath, [join(REPO_ROOT, "src", "cli", "index.ts"), ...args], {
      cwd,
      env: { ...clean, ...env, GEMINI_API_KEY: env.GEMINI_API_KEY ?? "" },
    });
    return { stdout, code: 0 };
  } catch (err) {
    const e = err as { stdout?: string; code?: number };
    return { stdout: e.stdout ?? "", code: e.code ?? 1 };
  }
}

/**
 * Phase 6 — doctor now validates workspace state (interrupted tasks, manifest).
 * CLI-doctor tests must run against an isolated clean fixture, not the shared
 * repo workspace which other parallel suites intentionally pollute.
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

// ===========================================================================
// A. CLI providers command
// ===========================================================================
describe("Phase 2.10 — CLI providers command", () => {
  it("A1. phase1 lists only mock providers", async () => {
    const { stdout, code } = await cli(["providers"]);
    assert.equal(code, 0);
    assert.match(stdout, /المزودون المسجلون/u);
    assert.match(stdout, /mock-openai/u);
    assert.ok(!stdout.includes("anthropic (حقيقي)"));
  });

  it("A2. phase2 lists real providers with Arabic status labels", async () => {
    const { stdout, code } = await cli(["providers", "--phase2"]);
    assert.equal(code, 0);
    assert.match(stdout, /المزودون المسجلون \(14\)/u);
    for (const id of ["anthropic", "openai", "openrouter", "local"]) {
      assert.match(stdout, new RegExp(`${id} \\(حقيقي\\)`, "u"), `${id} listed as real`);
    }
    assert.match(stdout, /مفتاح API/u);
    assert.match(stdout, /محلي/u);
    assert.match(stdout, /السياسة: غير واضحة/u);
  });

  it("A3. never prints credential values even when keys exist", async () => {
    const { stdout, code } = await cli(["providers", "--phase2"], { OPENAI_API_KEY: FAKE_OPENAI_KEY });
    assert.equal(code, 0);
    assert.ok(!stdout.includes(FAKE_OPENAI_KEY), "key value must never be printed");
    assert.match(stdout, /المفتاح متاح \(غير مطبوع\)/u);
  });
});

// ===========================================================================
// B. CLI models command
// ===========================================================================
describe("Phase 2.10 — CLI models command", () => {
  it("B1. phase2 lists real provider models with context and capabilities", async () => {
    const { stdout, code } = await cli(["models", "--phase2"]);
    assert.equal(code, 0);
    assert.match(stdout, /النماذج المسجلة/u);
    for (const model of ["claude-3-7-sonnet", "gpt-4o", "deepseek/deepseek-r1", "llama3.2:8b"]) {
      assert.match(stdout, new RegExp(model.replace("/", "\\/"), "u"), `${model} listed`);
    }
    assert.match(stdout, /توكن/u);
    assert.match(stdout, /برمجة/u);
  });

  it("B2. phase1 models exclude real providers", async () => {
    const { stdout, code } = await cli(["models"]);
    assert.equal(code, 0);
    assert.ok(!stdout.includes("claude-3-7-sonnet"));
    assert.ok(!stdout.includes("gpt-4o"));
  });
});

// ===========================================================================
// C. CLI quota command
// ===========================================================================
describe("Phase 2.10 — CLI quota command", () => {
  it("C1. real providers report UNKNOWN quota instead of invented numbers", async () => {
    const { stdout, code } = await cli(["quota", "--phase2"]);
    assert.equal(code, 0);
    assert.match(stdout, /حالة الحصص لكل مزود/u);
    for (const id of ["gemini", "anthropic", "openai", "openrouter", "local"]) {
      const line = stdout.split("\n").find((l) => l.includes(`- ${id}:`));
      assert.ok(line, `${id} quota line present`);
      assert.match(line!, /غير معروفة \(لا يتم اختراع أرقام حصص\)/u, `${id} must not fabricate quota`);
    }
  });

  it("C2. mock providers still expose their quota figures", async () => {
    const { stdout, code } = await cli(["quota"]);
    assert.equal(code, 0);
    assert.match(stdout, /mock-openai: متبقي/u);
  });
});

// ===========================================================================
// D. Doctor provider checks
// ===========================================================================
describe("Phase 2.10 — Doctor provider checks", () => {
  it("D1. doctor lists all four new provider checks and stays green without keys", async () => {
    for (const name of KNOWN_CREDENTIAL_ENV_NAMES) delete process.env[name];
    const checks = await runDoctor(REPO_ROOT);
    for (const label of ["Anthropic Provider", "OpenAI Provider", "OpenRouter Provider", "Local Ollama Provider"]) {
      const check = checks.find((c) => c.name === label);
      assert.ok(check, `${label} check present`);
      assert.equal(check.ok, true, `${label} must be informational OK without keys`);
    }
    const local = checks.find((c) => c.name === "Local Ollama Provider")!;
    assert.match(local.message, /المحرك المحلي/iu);
    const anthropic = checks.find((c) => c.name === "Anthropic Provider")!;
    assert.match(anthropic.message, /السياسة: غير واضحة/iu);
  });

  it("D2. doctor reports credential presence without printing values", async () => {
    const old = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = FAKE_OPENAI_KEY;
    try {
      const checks = await runDoctor(REPO_ROOT);
      const rendered = JSON.stringify(checks);
      assert.ok(!rendered.includes(FAKE_OPENAI_KEY), "doctor must not print key values");
      const openai = checks.find((c) => c.name === "OpenAI Provider")!;
      assert.match(openai.message, /المفتاح متاح \(غير مطبوع\)/u);
    } finally {
      if (old === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = old;
    }
  });

  it("D3. CLI doctor renders provider checks and exits 0", async (t) => {
    const fixture = await doctorFixture();
    t.after(fixture.cleanup);
    const { stdout, code } = await cli(["doctor"], {}, fixture.root);
    assert.equal(code, 0);
    for (const label of ["Anthropic Provider", "OpenAI Provider", "OpenRouter Provider", "Local Ollama Provider"]) {
      assert.ok(stdout.includes(label), `${label} rendered`);
    }
    assert.match(stdout, /النظام جاهز للعمل محليا/u);
  });

  it("D4. CLI doctor never prints key values with keys set", async (t) => {
    const fixture = await doctorFixture();
    t.after(fixture.cleanup);
    const { stdout, code } = await cli(["doctor"], { OPENAI_API_KEY: FAKE_OPENAI_KEY, GEMINI_API_KEY: "AIza-doctor-secret-1234567890" }, fixture.root);
    assert.equal(code, 0);
    assert.ok(!stdout.includes(FAKE_OPENAI_KEY));
    assert.ok(!stdout.includes("AIza-doctor-secret-1234567890"));
  });

  it("D5. renderDoctor includes all checks and an overall verdict", async (t) => {
    const fixture = await doctorFixture();
    t.after(fixture.cleanup);
    const checks = await runDoctor(fixture.root);
    const rendered = renderDoctor(checks);
    assert.ok(checks.length >= 17, `expected at least 17 checks, got ${checks.length}`);
    assert.match(rendered, /AI OS Doctor/u);
    assert.match(rendered, /النظام جاهز للعمل محليا/u);
  });
});

// ===========================================================================
// E. CLI command surface
// ===========================================================================
describe("Phase 2.10 — CLI command surface", () => {
  it("E1. unknown command lists the extended command set", async () => {
    const { stdout, code } = await cli(["definitely-not-a-command"]);
    assert.equal(code, 1);
    assert.match(stdout, /أمر غير معروف/u);
    assert.match(stdout, /providers/u);
    assert.match(stdout, /models/u);
    assert.match(stdout, /quota/u);
  });

  it("E2. start message advertises the new commands", async () => {
    const { stdout, code } = await cli(["start", "--phase2"]);
    assert.equal(code, 0);
    assert.match(stdout, /providers/u);
    assert.match(stdout, /models/u);
    assert.match(stdout, /quota/u);
  });
});
