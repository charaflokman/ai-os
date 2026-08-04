import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createPhase1System, createPhase2System } from "../src/core/system.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { runDoctor, renderDoctor } from "../src/core/doctor.ts";
import type { AccountResource, QuotaSnapshot } from "../src/core/types.ts";
import { nowIso } from "../src/core/ids.ts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = join(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "");
const CLI = join(REPO_ROOT, "src", "cli", "index.ts");

function freshRoot(prefix: string): string {
  return join(tmpdir(), `${prefix}_${Math.random().toString(36).slice(2, 10)}`);
}

function quota(accountResourceId: string, overrides?: Partial<QuotaSnapshot>): QuotaSnapshot {
  return {
    quotaSnapshotId: `quota_${accountResourceId}`,
    providerId: "openai",
    accountResourceId,
    capturedAt: nowIso(),
    rpmLimit: 60,
    tpmLimit: 120_000,
    rpdLimit: 1000,
    rpmRemaining: 60,
    tpmRemaining: 120_000,
    rpdRemaining: 1000,
    creditsRemaining: null,
    resetAt: new Date(Date.now() + 86_400_000).toISOString(),
    source: "manual",
    confidence: "high",
    ...overrides,
  };
}

function account(accountResourceId: string, providerId: string, overrides?: Partial<AccountResource>): AccountResource {
  return {
    accountResourceId,
    providerId,
    accountIdentifier: `${providerId}-t`,
    authenticationMethod: "mock",
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: [],
    quota: null,
    lastPolicyVerification: null,
    ...overrides,
  };
}

// ===========================================================================
// F — Account enable/disable propagation (registry authoritative)
// ===========================================================================
describe("Phase 3.0 — F. Account enable/disable propagation", () => {
  it("F1. every provider implements syncAccount (mocks + all real providers)", () => {
    const system = createPhase2System();
    const implemented = system.providers.filter((p) => typeof p.syncAccount === "function");
    assert.equal(implemented.length, system.providers.length, "all registered providers must support syncAccount");
  });

  it("F2. registry.disable propagates to every provider instance", () => {
    const system = createPhase2System();
    for (const provider of system.providers) {
      const id = provider.getAccount().accountResourceId;
      system.accountRegistry.disable(id);
    }
    for (const provider of system.providers) {
      assert.equal(provider.getAccount().enabled, false, `${provider.providerId} must reflect registry disable`);
    }
  });

  it("F3. registry.enable re-propagates to provider instances", () => {
    const system = createPhase2System();
    const openai = system.providers.find((p) => p.providerId === "openai")!;
    system.accountRegistry.disable(openai.getAccount().accountResourceId);
    assert.equal(openai.getAccount().enabled, false);
    system.accountRegistry.enable(openai.getAccount().accountResourceId);
    assert.equal(openai.getAccount().enabled, true);
  });

  it("F4. registry.updateQuota propagates to the provider instance only", () => {
    const system = createPhase2System();
    const openai = system.providers.find((p) => p.providerId === "openai")!;
    const anthropic = system.providers.find((p) => p.providerId === "anthropic")!;
    const id = openai.getAccount().accountResourceId;
    system.accountRegistry.updateQuota(id, quota(id, { tpmRemaining: 42 }));
    assert.equal(openai.getAccount().quota?.tpmRemaining, 42, "openai provider must reflect the registry quota");
    assert.notEqual(anthropic.getAccount().quota?.tpmRemaining ?? null, 42, "unrelated provider must not receive the update");
  });

  it("F5. unsubscribe stops propagation", () => {
    const registry = new AccountRegistry();
    const id = "acct_sub_t";
    registry.register(account(id, "mock-sub"));
    let updates = 0;
    const unsub = registry.subscribe(() => { updates += 1; });
    registry.disable(id);
    assert.equal(updates, 1);
    unsub();
    registry.enable(id);
    assert.equal(updates, 1, "unsubscribed listener must not receive updates");
  });

  it("F6. provider-level guard fires after registry disable (no key, no network)", async () => {
    const system = createPhase2System();
    const openai = system.providers.find((p) => p.providerId === "openai")!;
    system.accountRegistry.disable(openai.getAccount().accountResourceId);
    const result = await openai.execute({
      taskId: "t_f6",
      nodeId: "n1",
      modelId: "gpt-4o-mini",
      inputTokens: 10,
      outputTokens: 10,
    });
    assert.equal(result.success, false);
    assert.equal(result.error?.code, "POLICY_BLOCK");
  });

  it("F7. routing reflects propagated state end-to-end (phase1 system)", () => {
    const system = createPhase1System();
    system.accountRegistry.disable("acct_mock_openai");
    const openai = system.providers.find((p) => p.providerId === "mock-openai")!;
    assert.equal(openai.getAccount().enabled, false, "provider instance updated through the registry");
    const intake = system.intake.createMission({ objective: "Phase 3.0 F7 propagation routing task", requiredOutput: "Summary" });
    const difficulty = system.difficulty.assess(intake.mission!);
    const plan = system.router.buildResourcePlan(intake.mission!, difficulty);
    assert.ok(plan.selected);
    assert.notEqual(plan.selected.providerId, "mock-openai");
  });
});

// ===========================================================================
// O — CLI error redaction
// ===========================================================================
describe("Phase 3.0 — O. CLI error redaction", () => {
  it("O1. unexpected CLI errors never print secrets (redacted end-to-end)", async () => {
    const root = freshRoot("p30o1");
    const taskId = "sk-phase3clileak12345678901234567890";
    await mkdir(join(root, "workspace", taskId), { recursive: true });
    await writeFile(join(root, "workspace", taskId, "state.json"), "{", "utf8");
    try {
      const err = await execFileAsync(process.execPath, [CLI, "status", taskId], { cwd: root }).catch((e: Error & { code: number; stdout: string; stderr: string }) => e);
      assert.equal(err.code, 1, "corrupt state must exit nonzero");
      const output = `${err.stdout ?? ""}\n${err.stderr ?? ""}`;
      assert.ok(!output.includes(taskId), "the secret-shaped taskId must never appear in CLI output");
      assert.match(output, /\[REDACTED\]/u);
      assert.match(output, /خطأ/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("O2. non-secret errors still surface their message and exit 1", async () => {
    const root = freshRoot("p30o2");
    const taskId = "normal_task_id";
    await mkdir(join(root, "workspace", taskId), { recursive: true });
    await writeFile(join(root, "workspace", taskId, "state.json"), "{", "utf8");
    try {
      const err = await execFileAsync(process.execPath, [CLI, "status", taskId], { cwd: root }).catch((e: Error & { code: number; stdout: string; stderr: string }) => e);
      assert.equal(err.code, 1);
      const output = `${err.stdout ?? ""}\n${err.stderr ?? ""}`;
      assert.match(output, /corrupted_json_file/u);
      assert.match(output, /خطأ/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// ===========================================================================
// N — doctor --strict as a real security gate
// ===========================================================================
describe("Phase 3.0 — N. doctor strict security gate", () => {
  const PUBLIC_SECRET = "sk-phase3publeak12345678901234567890";
  const PRIVATE_SECRET = "sk-phase3privleak12345678901234567890";

  async function fixture(withPublicSecret: boolean, withPrivateSecret: boolean): Promise<string> {
    const root = freshRoot("p30n");
    await mkdir(join(root, "src", "cli"), { recursive: true });
    await mkdir(join(root, "private"), { recursive: true });
    await mkdir(join(root, "workspace"), { recursive: true });
    await writeFile(join(root, "package.json"), "{}\n", "utf8");
    await writeFile(join(root, "src", "cli", "index.ts"), "", "utf8");
    await writeFile(join(root, ".env.example"), "", "utf8");
    await writeFile(join(root, ".gitignore"), ".env\nprivate/\nworkspace/\n", "utf8");
    const accounts: Record<string, unknown> = { accounts: [] };
    if (withPrivateSecret) accounts.leak = PRIVATE_SECRET;
    await writeFile(join(root, "private", "accounts.local.json"), `${JSON.stringify(accounts, null, 2)}\n`, "utf8");
    if (withPublicSecret) {
      await writeFile(join(root, "src", "leak.txt"), `${PUBLIC_SECRET}\n`, "utf8");
    }
    return root;
  }

  it("N1. strict doctor passes on a clean fixture", async () => {
    const root = await fixture(false, false);
    try {
      const checks = await runDoctor(root, { strict: true });
      assert.ok(checks.every((c) => c.ok), renderDoctor(checks));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("N2. a secret in a public file fails doctor in both modes, without printing the value", async () => {
    const root = await fixture(true, false);
    try {
      for (const strict of [false, true]) {
        const checks = await runDoctor(root, { strict });
        const output = renderDoctor(checks);
        assert.ok(!checks.every((c) => c.ok), `strict=${strict}: secret must fail the gate`);
        assert.ok(!output.includes(PUBLIC_SECRET), "secret value must never be rendered");
        assert.match(output, /Security Scanner/u);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("N3. a secret inside private/ fails strict doctor only (proves --strict has real meaning)", async () => {
    const root = await fixture(false, true);
    try {
      const relaxed = await runDoctor(root, { strict: false });
      assert.ok(relaxed.every((c) => c.ok), "non-strict keeps current public-file scope");
      const strict = await runDoctor(root, { strict: true });
      assert.ok(!strict.every((c) => c.ok), "strict must scan private/");
      assert.ok(!renderDoctor(strict).includes(PRIVATE_SECRET), "secret value must never be rendered");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("N4. CLI doctor --strict exits nonzero on detection, never prints the secret", async () => {
    const root = await fixture(false, true);
    try {
      const relaxed = await execFileAsync(process.execPath, [CLI, "doctor"], { cwd: root });
      assert.equal(relaxed.code ?? 0, 0, "non-strict doctor stays green");
      const err = await execFileAsync(process.execPath, [CLI, "doctor", "--strict"], { cwd: root }).catch((e: Error & { code: number; stdout: string; stderr: string }) => e);
      assert.equal(err.code, 1, "strict doctor must exit nonzero");
      const output = `${err.stdout ?? ""}\n${err.stderr ?? ""}`;
      assert.ok(!output.includes(PRIVATE_SECRET), "secret value must never be printed");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
