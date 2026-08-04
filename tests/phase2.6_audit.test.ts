import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { CredentialResolver, isValidCredentialEnvName, KNOWN_CREDENTIAL_ENV_NAMES } from "../src/core/credentialResolver.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { SecurityScanner } from "../src/core/securityScanner.ts";
import { runDoctor } from "../src/core/doctor.ts";
import type { AccountResource, CredentialRef, QuotaSnapshot } from "../src/core/types.ts";

function makeAccount(id = "acct_audit_001", overrides?: Partial<AccountResource>): AccountResource {
  return {
    accountResourceId: id,
    providerId: "mock-openai",
    accountIdentifier: "audit-account",
    authenticationMethod: "api_key",
    policyStatus: "RESTRICTED",
    enabled: true,
    availableModels: ["gpt-4"],
    quota: null,
    lastPolicyVerification: null,
    ...overrides,
  };
}

function makeCredential(accountResourceId: string, secretName = "OPENAI_API_KEY", overrides?: Partial<CredentialRef>): CredentialRef {
  return {
    credentialRefId: `cred_${accountResourceId}`,
    providerId: "mock-openai",
    accountResourceId,
    secretBackend: "environment",
    secretName,
    scopeSummary: "audit",
    createdAt: null,
    rotatedAt: null,
    enabled: true,
    ...overrides,
  };
}

function makeQuota(accountResourceId: string, tpm = 5000): QuotaSnapshot {
  return {
    quotaSnapshotId: `q_${accountResourceId}`,
    providerId: "mock-openai",
    accountResourceId,
    capturedAt: new Date().toISOString(),
    rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
    rpmRemaining: 50, tpmRemaining: tpm, rpdRemaining: 500,
    creditsRemaining: null,
    resetAt: new Date(Date.now() + 3600000).toISOString(),
    source: "mock", confidence: "high",
  };
}

const savedEnv = { ...process.env };

// ===========================================================================
// 1–5, 27, 28: CredentialResolver failure-path scenarios
// ===========================================================================
describe("Audit — CredentialResolver failure paths", () => {
  const resolver = new CredentialResolver();

  it("1. credential missing (env var never set) returns null", () => {
    delete process.env.AUDIT_UNSET_KEY;
    const ref = makeCredential("acct_1", "AUDIT_UNSET_KEY");
    assert.equal(resolver.resolve(ref), null);
  });

  it("2. credential empty string returns null", () => {
    process.env.AUDIT_EMPTY_KEY = "";
    const ref = makeCredential("acct_2", "AUDIT_EMPTY_KEY");
    assert.equal(resolver.resolve(ref), null);
    delete process.env.AUDIT_EMPTY_KEY;
  });

  it("3. credential whitespace-only returns null", () => {
    process.env.AUDIT_WS_KEY = "   ";
    const ref = makeCredential("acct_3", "AUDIT_WS_KEY");
    assert.equal(resolver.resolve(ref), null);
    delete process.env.AUDIT_WS_KEY;
  });

  it("3b. malformed CredentialRef (undefined secretName) returns null", () => {
    const malformed = makeCredential("acct_3b", "AUDIT_MALFORMED", { secretName: undefined as unknown as string });
    assert.equal(resolver.resolve(malformed), null);
  });

  it("3c. malformed CredentialRef (undefined enabled) returns null (fail-safe)", () => {
    const malformed = makeCredential("acct_3c", "AUDIT_UNSET_KEY", { enabled: undefined as unknown as boolean });
    assert.equal(resolver.resolve(malformed), null);
  });

  it("4. wrong provider credential — resolveForProvider unknown returns null", () => {
    assert.equal(resolver.resolveForProvider("nonexistent-provider"), null);
  });

  it("5. wrong account reference — resolveCredential on account without cred returns null", () => {
    const reg = new AccountRegistry();
    reg.register(makeAccount("acct_5"));
    assert.equal(reg.resolveCredential("acct_5"), null);
  });

  it("28. unknown credential backend returns null", () => {
    const ref = makeCredential("acct_28", "AUDIT_UNSET_KEY", {
      secretBackend: "unknown_backend" as CredentialRef["secretBackend"],
    });
    assert.equal(resolver.resolve(ref), null);
  });
});

// ===========================================================================
// 6, 29: Disabled-account bypass
// ===========================================================================
describe("Audit — disabled-account credential bypass", () => {
  let reg: AccountRegistry;

  before(() => {
    reg = new AccountRegistry();
    const acct = makeAccount("acct_disabled", { enabled: false });
    reg.register(acct, makeCredential("acct_disabled"));
    process.env.OPENAI_API_KEY = "sk-disabled-account-real-secret-value-123456789";
  });

  after(() => {
    delete process.env.OPENAI_API_KEY;
  });

  it("29. resolveCredential on disabled account MUST return null (no bypass)", () => {
    assert.equal(reg.resolveCredential("acct_disabled"), null);
  });

  it("29b. hasCredential on disabled account MUST be false (no bypass)", () => {
    assert.equal(reg.hasCredential("acct_disabled"), false);
  });

  it("6. disabling an enabled account then resolving must return null", () => {
    const r2 = new AccountRegistry();
    r2.register(makeAccount("acct_toggle_audit"), makeCredential("acct_toggle_audit"));
    assert.equal(r2.resolveCredential("acct_toggle_audit"), "sk-disabled-account-real-secret-value-123456789");
    r2.disable("acct_toggle_audit");
    assert.equal(r2.resolveCredential("acct_toggle_audit"), null);
  });
});

// ===========================================================================
// 7, 8, 9–11, 12, 30: AccountRegistry state integrity
// ===========================================================================
describe("Audit — AccountRegistry state integrity", () => {
  it("7. duplicate account registration throws", () => {
    const reg = new AccountRegistry();
    reg.register(makeAccount("acct_dup"));
    assert.throws(() => reg.register(makeAccount("acct_dup")), /مسجل مسبقًا/);
  });

  it("8. duplicate account allowed AFTER unregister", () => {
    const reg = new AccountRegistry();
    reg.register(makeAccount("acct_reuse"));
    reg.unregister("acct_reuse");
    reg.register(makeAccount("acct_reuse"));
    assert.equal(reg.size, 1);
    assert.equal(reg.get("acct_reuse")?.accountResourceId, "acct_reuse");
  });

  it("9. mutating object returned by get() does not affect registry", () => {
    const reg = new AccountRegistry();
    reg.register(makeAccount("acct_mut"));
    const copy = reg.get("acct_mut")!;
    copy.enabled = false;
    copy.availableModels.push("gpt-5");
    copy.quota = makeQuota("acct_mut");
    const fresh = reg.get("acct_mut")!;
    assert.equal(fresh.enabled, true);
    assert.equal(fresh.availableModels.length, 1);
    assert.equal(fresh.quota, null);
  });

  it("10. mutating object returned by list() does not affect registry", () => {
    const reg = new AccountRegistry();
    reg.register(makeAccount("acct_list1"));
    reg.register(makeAccount("acct_list2"));
    const list = reg.list();
    list[0].accountResourceId = "hacked";
    list[0].enabled = false;
    assert.equal(reg.get("acct_list1")?.accountResourceId, "acct_list1");
    assert.equal(reg.get("acct_list1")?.enabled, true);
  });

  it("11. mutating object returned by getByProvider() does not affect registry", () => {
    const reg = new AccountRegistry();
    reg.register(makeAccount("acct_gbp"));
    const results = reg.getByProvider("mock-openai");
    results[0].providerId = "hacked";
    results[0].availableModels.length = 0;
    assert.equal(reg.get("acct_gbp")?.providerId, "mock-openai");
    assert.equal(reg.get("acct_gbp")?.availableModels.length, 1);
  });

  it("12. updateQuota on unknown account returns undefined", () => {
    const reg = new AccountRegistry();
    assert.equal(reg.updateQuota("nonexistent", makeQuota("nonexistent")), undefined);
  });

  it("30. register does not retain caller's later mutations (deep-enough copy)", () => {
    const reg = new AccountRegistry();
    const acct = makeAccount("acct_late_mut", { availableModels: ["a"], quota: makeQuota("acct_late_mut") });
    reg.register(acct);
    acct.enabled = false;
    acct.availableModels.push("b");
    acct.quota!.tpmRemaining = 0;
    const stored = reg.get("acct_late_mut")!;
    assert.equal(stored.enabled, true);
    assert.equal(stored.availableModels.length, 1);
    assert.equal(stored.quota!.tpmRemaining, 5000);
  });

  it("12b. updateQuota preserves account identity and enables no bypass", () => {
    const reg = new AccountRegistry();
    reg.register(makeAccount("acct_uq", { enabled: false }));
    reg.updateQuota("acct_uq", makeQuota("acct_uq", 3000));
    assert.equal(reg.get("acct_uq")?.enabled, false);
    assert.equal(reg.get("acct_uq")?.quota?.tpmRemaining, 3000);
  });
});

// ===========================================================================
// 13–19: SecurityScanner behavior incl. secret-exposure check
// ===========================================================================
describe("Audit — SecurityScanner behavior & leak checks", () => {
  const scanner = new SecurityScanner();

  it("13. scanner detects fake secrets", () => {
    const findings = scanner.scanContent('api_key = "sk-fake-key-abcdefghijklmnopqrstuvwxyz123456";', "f.ts");
    assert.ok(findings.length >= 1);
  });

  it("14. scanner detects secrets on multiline content", () => {
    const content = "line1\nline2\nconst token = \"ghp_abcdefghijklmnopqrstuvwxyz1234567890\";\nline4";
    const findings = scanner.scanContent(content, "multi.ts");
    assert.ok(findings.some((f) => f.pattern === "GitHub personal access token"));
  });

  it("16. scanner on nonexistent path returns empty (no throw)", async () => {
    const findings = await scanner.scanFile("C:/nonexistent_dir/nonexistent_file_xyz.txt");
    assert.deepEqual(findings, []);
  });

  it("18. scanner on binary-like content does not crash", () => {
    const binary = "\u0000\u0001\u0002PNG\u0000\u0000\u0000\u000d\u000aIHD\u0000sk-0000\u0001\u0000";
    const findings = scanner.scanContent(binary, "image.png");
    assert.ok(Array.isArray(findings));
  });

  it("19. scanner must NOT expose the secret value in findings (snippet redacted)", () => {
    const secret = "sk-audit-real-secret-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456";
    const findings = scanner.scanContent(`const apiKey = "${secret}";`, "leak.ts");
    assert.ok(findings.length >= 1);
    const combined = JSON.stringify(findings);
    assert.equal(combined.includes(secret), false, "finding content must not include the raw secret");
    assert.equal(combined.includes("[REDACTED]"), true, "finding snippet must be redacted");
  });

  it("19b. scanner snippet must not leak shortened secrets either", () => {
    const secret = "sk-leak-check-123456789012345678901234567890";
    const findings = scanner.scanContent(`password = "${secret}";`, "leak2.ts");
    const combined = JSON.stringify(findings);
    assert.equal(combined.includes(secret), false);
  });
});

// ===========================================================================
// 20–22: Doctor behavior
// ===========================================================================
describe("Audit — Doctor behavior", () => {
  it("20. doctor with no credentials reports OK (no secrets in env)", async () => {
    for (const name of KNOWN_CREDENTIAL_ENV_NAMES) delete process.env[name];
    const checks = await runDoctor(process.cwd());
    const credentialCheck = checks.find((c) => c.name === "Credential Resolver");
    assert.ok(credentialCheck !== undefined);
    assert.equal(credentialCheck.ok, true);
  });

  it("21. doctor reports presence without printing credential values", async () => {
    process.env.OPENAI_API_KEY = "sk-doctor-secret-1234567890123456789012345678";
    const checks = await runDoctor(process.cwd());
    const credentialCheck = checks.find((c) => c.name === "Credential Resolver");
    assert.ok(credentialCheck !== undefined);
    assert.ok(JSON.stringify(checks).includes("sk-doctor-secret") === false, "doctor output must not contain the secret");
    delete process.env.OPENAI_API_KEY;
  });

  it("22. doctor check outputs never contain secret values from any check", async () => {
    process.env.GEMINI_API_KEY = "AIza-doctor-secret-1234567890";
    const checks = await runDoctor(process.cwd());
    const rendered = checks.map((c) => c.message).join(" | ");
    assert.equal(rendered.includes("AIza-doctor-secret"), false);
    delete process.env.GEMINI_API_KEY;
  });
});

// ===========================================================================
// 23, 24: Concurrency / consistency
// ===========================================================================
describe("Audit — concurrency consistency", () => {
  it("23. concurrent registry operations remain consistent", async () => {
    const reg = new AccountRegistry();
    const tasks = Array.from({ length: 50 }, async (_, i) => {
      reg.register(makeAccount(`acct_conc_${i}`));
      reg.updateQuota(`acct_conc_${i}`, makeQuota(`acct_conc_${i}`, i));
    });
    await Promise.all(tasks);
    assert.equal(reg.size, 50);
    assert.equal(reg.get("acct_conc_10")?.quota?.tpmRemaining, 10);
  });

  it("24. concurrent credential resolution returns consistent results", async () => {
    const reg = new AccountRegistry();
    process.env.OPENAI_API_KEY = "sk-concurrent-cred-12345678901234567890123456";
    reg.register(makeAccount("acct_conc_cred"), makeCredential("acct_conc_cred"));
    const results = await Promise.all(
      Array.from({ length: 20 }, () => reg.resolveCredential("acct_conc_cred"))
    );
    for (const r of results) assert.equal(r, "sk-concurrent-cred-12345678901234567890123456");
    delete process.env.OPENAI_API_KEY;
  });
});

// ===========================================================================
// 25, 26: Secret in error path / trace-like output
// ===========================================================================
describe("Audit — no secret in errors or trace-like output", () => {
  it("25. resolve errors never embed the secret value", () => {
    process.env.AUDIT_ERR_KEY = "sk-error-path-1234567890123456789012345678";
    const resolver = new CredentialResolver();
    const ref = makeCredential("acct_err", "AUDIT_ERR_KEY");
    try {
      resolver.resolve(ref);
    } catch (e) {
      assert.equal(String(e).includes("sk-error-path"), false);
    }
    delete process.env.AUDIT_ERR_KEY;
  });

  it("26. AccountRegistry errors embed IDs but never secret values", () => {
    process.env.AUDIT_REG_KEY = "sk-registry-secret-1234567890123456789012345678";
    const reg = new AccountRegistry();
    reg.register(makeAccount("acct_reg_err"), makeCredential("acct_reg_err", "AUDIT_REG_KEY"));
    try {
      reg.register(makeAccount("acct_reg_err"));
    } catch (e) {
      const msg = String(e);
      assert.equal(msg.includes("sk-registry-secret"), false);
    }
    delete process.env.AUDIT_REG_KEY;
  });
});

// ===========================================================================
// SecurityScanner directory walking
// ===========================================================================
describe("Audit — SecurityScanner directory walking", () => {
  it("15. scans nested directories and finds secrets", async () => {
    const fs = await import("node:fs/promises");
    const { join } = await import("node:path");
    const root = join(process.env.TEMP || "/tmp", `aios_audit_${Date.now()}`);
    await fs.mkdir(join(root, "nested", "deep"), { recursive: true });
    await fs.writeFile(join(root, "nested", "deep", "secret.txt"), 'api_key="sk-nested-secret-1234567890123456789012345678"', "utf8");
    await fs.writeFile(join(root, "safe.txt"), "const x = 1;", "utf8");
    const scanner = new SecurityScanner();
    const findings = await scanner.scanDirectory(root);
    assert.ok(findings.some((f) => f.pattern === "API key assignment"));
    await fs.rm(root, { recursive: true, force: true });
  });

  it("16b. scanner swallows unreadable directory (no throw)", async () => {
    const scanner = new SecurityScanner();
    const findings = await scanner.scanDirectory("C:/definitely_does_not_exist_xyz");
    assert.deepEqual(findings, []);
  });
});

// ===========================================================================
// Bug D: doctor Security Scanner check must be REAL (not an always-PASS stub)
// ===========================================================================
describe("Audit — Security Scanner doctor check detects real secrets", () => {
  let root: string;

  async function scaffold(includeSecret: boolean): Promise<string> {
    const fs = await import("node:fs/promises");
    const { join } = await import("node:path");
    const dir = join(process.env.TEMP || "/tmp", `aios_doctor_${Date.now()}_${Math.floor(Math.random() * 1e6)}`);
    await fs.mkdir(join(dir, "src", "cli"), { recursive: true });
    await fs.mkdir(join(dir, "private"), { recursive: true });
    await fs.writeFile(join(dir, "package.json"), '{"name":"audit","version":"0.0.1"}', "utf8");
    await fs.writeFile(join(dir, "src", "cli", "index.ts"), "export {};\n", "utf8");
    await fs.writeFile(join(dir, ".env.example"), "# example\n", "utf8");
    await fs.writeFile(join(dir, ".gitignore"), ".env\nprivate/\n", "utf8");
    await fs.writeFile(join(dir, "private", "accounts.local.json"), '{"accounts":[]}', "utf8");
    if (includeSecret) {
      await fs.writeFile(join(dir, "example.conf"), 'token = "abcdefghij12345";\n', "utf8");
    }
    return dir;
  }

  it("doctor Security Scanner check FAILS when a secret file exists", async () => {
    const fs = await import("node:fs/promises");
    root = await scaffold(true);
    const checks = await runDoctor(root);
    const scannerCheck = checks.find((c) => c.name === "Security Scanner");
    assert.ok(scannerCheck !== undefined, "Security Scanner check must exist");
    assert.equal(scannerCheck!.ok, false, "must FAIL when a real secret exists");
    assert.ok(scannerCheck!.message.includes("example.conf"), "message must identify the offending file");
    await fs.rm(root, { recursive: true, force: true });
  });

  it("doctor Security Scanner check PASSES when no secret file exists", async () => {
    const fs = await import("node:fs/promises");
    root = await scaffold(false);
    const checks = await runDoctor(root);
    const scannerCheck = checks.find((c) => c.name === "Security Scanner");
    assert.ok(scannerCheck !== undefined);
    assert.equal(scannerCheck!.ok, true);
    await fs.rm(root, { recursive: true, force: true });
  });
});

// ===========================================================================
// Gate review — credential provider/account consistency
// ===========================================================================
describe("Gate review — credential provider/account consistency", () => {
  it("register rejects credential whose providerId differs from account providerId", () => {
    const reg = new AccountRegistry();
    assert.throws(
      () => reg.register(
        makeAccount("acct_pp_mismatch"),
        makeCredential("acct_pp_mismatch", "OPENAI_API_KEY", { providerId: "mock-anthropic" })
      ),
      /لا يطابق/
    );
  });

  it("register rejects mismatch even when accountResourceId matches (no silent attach)", () => {
    const reg = new AccountRegistry();
    assert.throws(
      () => reg.register(
        makeAccount("acct_pp_same_id"),
        makeCredential("acct_pp_same_id", "GEMINI_API_KEY", { providerId: "google_gemini" })
      ),
      /لا يطابق/
    );
  });

  it("register accepts credential whose providerId matches account providerId", () => {
    const reg = new AccountRegistry();
    const acct = makeAccount("acct_pp_match", { providerId: "mock-anthropic" });
    const cred = makeCredential("acct_pp_match", "ANTHROPIC_API_KEY", { providerId: "mock-anthropic" });
    reg.register(acct, cred);
    assert.equal(reg.getCredentialRef("acct_pp_match")?.providerId, "mock-anthropic");
    assert.equal(reg.hasCredential("acct_pp_match"), false, "ANTHROPIC_API_KEY unset -> no credential");
  });

  it("account without credential is unaffected by the consistency check", () => {
    const reg = new AccountRegistry();
    reg.register(makeAccount("acct_pp_none"));
    assert.equal(reg.resolveCredential("acct_pp_none"), null);
  });
});

// ===========================================================================
// Bug C: resolve() must not read arbitrary env vars
// ===========================================================================
describe("Audit — credential reference validation", () => {
  it("resolve() rejects non-credential env var names (no arbitrary env read)", () => {
    process.env.PATH_PLACEHOLDER = "C:\\Windows\\System32";
    process.env.DATABASE_URL = "postgres://user:pass@host/db";
    const resolver = new CredentialResolver();
    const ref1 = makeCredential("acct_env1", "PATH_PLACEHOLDER");
    const ref2 = makeCredential("acct_env2", "DATABASE_URL");
    assert.equal(resolver.resolve(ref1), null);
    assert.equal(resolver.resolve(ref2), null);
    delete process.env.PATH_PLACEHOLDER;
    delete process.env.DATABASE_URL;
  });

  it("resolve() accepts known credential env names", () => {
    process.env.OPENAI_API_KEY = "sk-known-name-1234567890123456789012345678";
    const resolver = new CredentialResolver();
    const ref = makeCredential("acct_known", "OPENAI_API_KEY");
    assert.equal(resolver.resolve(ref), "sk-known-name-1234567890123456789012345678");
    delete process.env.OPENAI_API_KEY;
  });
});
