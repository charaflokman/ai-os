import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { CredentialResolver, isValidCredentialEnvName, KNOWN_CREDENTIAL_ENV_NAMES } from "../src/core/credentialResolver.ts";
import { AccountRegistry } from "../src/core/accountRegistry.ts";
import { SecurityScanner } from "../src/core/securityScanner.ts";
import type { AccountResource, CredentialRef, QuotaSnapshot } from "../src/core/types.ts";

// ===========================================================================
// Section 1: CredentialResolver
// ===========================================================================
describe("Phase 2.6 — CredentialResolver", () => {
  let resolver: CredentialResolver;
  const origEnv = { ...process.env };

  before(() => {
    process.env.TEST_OPENAI_KEY = "sk-test-key-12345";
    process.env.TEST_GEMINI_KEY = "test-gemini-key";
    resolver = new CredentialResolver();
  });

  after(() => {
    delete process.env.TEST_OPENAI_KEY;
    delete process.env.TEST_GEMINI_KEY;
  });

  it("KNOWN_CREDENTIAL_ENV_NAMES contains expected names", () => {
    assert.ok(KNOWN_CREDENTIAL_ENV_NAMES.includes("OPENAI_API_KEY"));
    assert.ok(KNOWN_CREDENTIAL_ENV_NAMES.includes("GEMINI_API_KEY"));
    assert.ok(KNOWN_CREDENTIAL_ENV_NAMES.includes("ANTHROPIC_API_KEY"));
    assert.ok(KNOWN_CREDENTIAL_ENV_NAMES.includes("OPENROUTER_API_KEY"));
    assert.equal(KNOWN_CREDENTIAL_ENV_NAMES.length, 9);
  });

  it("isValidCredentialEnvName returns true for known names", () => {
    assert.equal(isValidCredentialEnvName("OPENAI_API_KEY"), true);
    assert.equal(isValidCredentialEnvName("GEMINI_API_KEY"), true);
  });

  it("isValidCredentialEnvName returns false for unknown names", () => {
    assert.equal(isValidCredentialEnvName("MY_CUSTOM_KEY"), false);
    assert.equal(isValidCredentialEnvName(""), false);
  });

  it("resolve returns null for disabled credential ref", () => {
    const ref: CredentialRef = {
      credentialRefId: "cred_test_disabled",
      providerId: "test",
      accountResourceId: "acct_test",
      secretBackend: "environment",
      secretName: "TEST_OPENAI_KEY",
      scopeSummary: "test",
      createdAt: null,
      rotatedAt: null,
      enabled: false,
    };
    assert.equal(resolver.resolve(ref), null);
  });

  it("resolve returns null for non-environment backend", () => {
    const ref: CredentialRef = {
      credentialRefId: "cred_test_keychain",
      providerId: "test",
      accountResourceId: "acct_test",
      secretBackend: "keychain",
      secretName: "TEST_OPENAI_KEY",
      scopeSummary: "test",
      createdAt: null,
      rotatedAt: null,
      enabled: true,
    };
    assert.equal(resolver.resolve(ref), null);
  });

  it("resolve returns null when env var is empty", () => {
    const ref: CredentialRef = {
      credentialRefId: "cred_test_empty",
      providerId: "test",
      accountResourceId: "acct_test",
      secretBackend: "environment",
      secretName: "TEST_EMPTY_KEY",
      scopeSummary: "test",
      createdAt: null,
      rotatedAt: null,
      enabled: true,
    };
    assert.equal(resolver.resolve(ref), null);
  });

  it("resolve returns value for valid enabled credential", () => {
    process.env.OPENAI_API_KEY = "sk-real-value";
    const ref: CredentialRef = {
      credentialRefId: "cred_test_valid",
      providerId: "test",
      accountResourceId: "acct_test",
      secretBackend: "environment",
      secretName: "OPENAI_API_KEY",
      scopeSummary: "test",
      createdAt: null,
      rotatedAt: null,
      enabled: true,
    };
    assert.equal(resolver.resolve(ref), "sk-real-value");
    delete process.env.OPENAI_API_KEY;
  });

  it("resolveForProvider returns null for unmapped provider", () => {
    assert.equal(resolver.resolveForProvider("unknown-provider"), null);
  });

  it("resolveForProvider returns null when env var is not set", () => {
    delete process.env.OPENAI_API_KEY;
    assert.equal(resolver.resolveForProvider("openai"), null);
  });

  it("resolveForProvider maps provider IDs to expected env names", () => {
    process.env.OPENAI_API_KEY = "sk-mapped";
    assert.equal(resolver.resolveForProvider("openai"), "sk-mapped");
    assert.equal(resolver.resolveForProvider("mock-openai"), "sk-mapped");
    delete process.env.OPENAI_API_KEY;
  });

  it("resolveForProvider is case-insensitive", () => {
    process.env.OPENAI_API_KEY = "sk-case-test";
    assert.equal(resolver.resolveForProvider("OPENAI"), "sk-case-test");
    assert.equal(resolver.resolveForProvider("Mock-OpenAI"), "sk-case-test");
    delete process.env.OPENAI_API_KEY;
  });

  it("listAvailableProviders returns only providers with keys set", () => {
    for (const name of KNOWN_CREDENTIAL_ENV_NAMES) {
      delete process.env[name];
    }
    const available = resolver.listAvailableProviders();
    assert.equal(available.length, 0);
  });
});

// ===========================================================================
// Section 2: AccountRegistry
// ===========================================================================
describe("Phase 2.6 — AccountRegistry", () => {
  let registry: AccountRegistry;
  let testAccount: AccountResource;
  let testQuota: QuotaSnapshot;

  before(() => {
    registry = new AccountRegistry();
    testAccount = {
      accountResourceId: "acct_test_001",
      providerId: "mock-openai",
      accountIdentifier: "test-account",
      authenticationMethod: "api_key",
      policyStatus: "RESTRICTED",
      enabled: true,
      availableModels: ["gpt-4"],
      quota: null,
      lastPolicyVerification: null,
    };
    testQuota = {
      quotaSnapshotId: "q_test_001",
      providerId: "mock-openai",
      accountResourceId: "acct_test_001",
      capturedAt: new Date().toISOString(),
      rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
      rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500,
      creditsRemaining: null,
      resetAt: new Date(Date.now() + 3600000).toISOString(),
      source: "mock", confidence: "high",
    };
  });

  it("starts empty", () => {
    assert.equal(registry.size, 0);
    assert.equal(registry.list().length, 0);
  });

  it("register adds an account", () => {
    registry.register(testAccount);
    assert.equal(registry.size, 1);
  });

  it("register throws for duplicate accountResourceId", () => {
    assert.throws(() => registry.register(testAccount), /مسجل مسبقًا/);
  });

  it("get returns a defensive copy of an existing account", () => {
    const retrieved = registry.get("acct_test_001");
    assert.ok(retrieved !== undefined);
    assert.equal(retrieved!.accountResourceId, "acct_test_001");
    assert.equal(retrieved!.providerId, "mock-openai");
    assert.equal(retrieved!.enabled, true);
    retrieved!.enabled = false;
    const retrievedAgain = registry.get("acct_test_001");
    assert.equal(retrievedAgain!.enabled, true);
  });

  it("get returns undefined for unknown account", () => {
    assert.equal(registry.get("nonexistent"), undefined);
  });

  it("getByProvider returns accounts matching providerId", () => {
    const results = registry.getByProvider("mock-openai");
    assert.equal(results.length, 1);
    assert.equal(results[0].accountResourceId, "acct_test_001");
  });

  it("getByProvider returns empty array for unknown provider", () => {
    assert.equal(registry.getByProvider("unknown").length, 0);
  });

  it("getByProvider returns defensive copies", () => {
    const results = registry.getByProvider("mock-openai");
    results[0].providerId = "hacked";
    const results2 = registry.getByProvider("mock-openai");
    assert.equal(results2[0].providerId, "mock-openai");
  });

  it("list returns all accounts as defensive copies", () => {
    const accounts = registry.list();
    assert.equal(accounts.length, 1);
    accounts[0].accountResourceId = "hacked";
    assert.equal(registry.get("acct_test_001")!.accountResourceId, "acct_test_001");
  });

  it("unregister removes an account", () => {
    const tempAccount: AccountResource = {
      accountResourceId: "acct_temp",
      providerId: "temp",
      accountIdentifier: "temp",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    };
    registry.register(tempAccount);
    assert.equal(registry.size, 2);
    assert.equal(registry.unregister("acct_temp"), true);
    assert.equal(registry.size, 1);
    assert.equal(registry.unregister("nonexistent"), false);
  });

  it("enable and disable work correctly", () => {
    const tempAccount: AccountResource = {
      accountResourceId: "acct_toggle",
      providerId: "test",
      accountIdentifier: "toggle-test",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: false,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    };
    registry.register(tempAccount);
    assert.equal(registry.get("acct_toggle")!.enabled, false);
    registry.enable("acct_toggle");
    assert.equal(registry.get("acct_toggle")!.enabled, true);
    registry.disable("acct_toggle");
    assert.equal(registry.get("acct_toggle")!.enabled, false);
    registry.unregister("acct_toggle");
  });

  it("enable throws for unknown account", () => {
    assert.throws(() => registry.enable("nonexistent"), /غير موجود/);
  });

  it("disable throws for unknown account", () => {
    assert.throws(() => registry.disable("nonexistent"), /غير موجود/);
  });

  it("register with quota preserves quota data", () => {
    const accountWithQuota: AccountResource = {
      accountResourceId: "acct_with_quota",
      providerId: "mock-openai",
      accountIdentifier: "quota-test",
      authenticationMethod: "api_key",
      policyStatus: "RESTRICTED",
      enabled: true,
      availableModels: ["gpt-4"],
      quota: testQuota,
      lastPolicyVerification: null,
    };
    registry.register(accountWithQuota);
    const retrieved = registry.get("acct_with_quota");
    assert.equal(retrieved!.quota!.tpmRemaining, 50000);
    assert.equal(retrieved!.quota!.rpmRemaining, 50);
    registry.unregister("acct_with_quota");
  });

  it("updateQuota updates and returns the account", () => {
    const newQuota: QuotaSnapshot = {
      quotaSnapshotId: "q_new", providerId: "mock-openai", accountResourceId: "acct_test_001",
      capturedAt: new Date().toISOString(),
      rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
      rpmRemaining: 10, tpmRemaining: 2000, rpdRemaining: 100,
      creditsRemaining: null,
      resetAt: new Date(Date.now() + 3600000).toISOString(),
      source: "api", confidence: "high",
    };
    const updated = registry.updateQuota("acct_test_001", newQuota);
    assert.ok(updated !== undefined);
    assert.equal(updated.quota!.tpmRemaining, 2000);
    assert.equal(updated.quota!.rpmRemaining, 10);
    const retrieved = registry.get("acct_test_001");
    assert.equal(retrieved!.quota!.tpmRemaining, 2000);
  });

  it("updateQuota returns undefined for unknown account", () => {
    const newQuota: QuotaSnapshot = {
      quotaSnapshotId: "q_none", providerId: "test", accountResourceId: "nonexistent",
      capturedAt: new Date().toISOString(),
      rpmLimit: 100, tpmLimit: 100000, rpdLimit: 1000,
      rpmRemaining: 50, tpmRemaining: 50000, rpdRemaining: 500,
      creditsRemaining: null,
      resetAt: new Date(Date.now() + 3600000).toISOString(),
      source: "mock", confidence: "high",
    };
    assert.equal(registry.updateQuota("nonexistent", newQuota), undefined);
  });

  it("register with credential ref stores it", () => {
    const credRef: CredentialRef = {
      credentialRefId: "cred_test_reg",
      providerId: "mock-openai",
      accountResourceId: "acct_test_001",
      secretBackend: "environment",
      secretName: "OPENAI_API_KEY",
      scopeSummary: "test registration with credential",
      createdAt: new Date().toISOString(),
      rotatedAt: null,
      enabled: true,
    };
    const freshRegistry = new AccountRegistry();
    freshRegistry.register(testAccount, credRef);
    const stored = freshRegistry.getCredentialRef("acct_test_001");
    assert.ok(stored !== undefined);
    assert.equal(stored!.credentialRefId, "cred_test_reg");
    assert.equal(stored!.secretName, "OPENAI_API_KEY");
  });

  it("getCredentialRef returns undefined when no credential stored", () => {
    assert.equal(registry.getCredentialRef("acct_test_001"), undefined);
  });

  it("register throws when credential accountResourceId mismatches", () => {
    const mismatchAccount: AccountResource = {
      accountResourceId: "acct_mismatch",
      providerId: "test",
      accountIdentifier: "mismatch-test",
      authenticationMethod: "mock",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    };
    const badCred: CredentialRef = {
      credentialRefId: "cred_bad",
      providerId: "test",
      accountResourceId: "wrong_id",
      secretBackend: "environment",
      secretName: "TEST_KEY",
      scopeSummary: "mismatch",
      createdAt: null,
      rotatedAt: null,
      enabled: true,
    };
    assert.throws(() => registry.register(mismatchAccount, badCred), /لا يطابق/);
  });

  it("hasCredential returns false when account not found", () => {
    assert.equal(registry.hasCredential("nonexistent"), false);
  });
});

// ===========================================================================
// Section 3: SecurityScanner
// ===========================================================================
describe("Phase 2.6 — SecurityScanner", () => {
  const scanner = new SecurityScanner();

  it("finds OpenAI-format API keys", () => {
    const findings = scanner.scanContent('const key = "sk-AbCdefGhIjKlMnOpQrStUvWxYz123456";', "test.ts");
    assert.ok(findings.length >= 1);
    assert.equal(findings[0].pattern, "OpenAI-format API key");
    assert.equal(findings[0].severity, "high");
  });

  it("finds GitHub personal access tokens", () => {
    const findings = scanner.scanContent('token = "ghp_AbCdefGhIjKlMnOpQrStUvWxYz123456AbCd";', "test.ts");
    assert.ok(findings.length >= 1);
    assert.ok(findings.some((f) => f.pattern === "GitHub personal access token"));
  });

  it("finds private keys", () => {
    const content = "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----";
    const findings = scanner.scanContent(content, "test.pem");
    assert.ok(findings.length >= 1);
    assert.ok(findings.some((f) => f.pattern === "Private key"));
  });

  it("finds JWT tokens", () => {
    const findings = scanner.scanContent(
      'const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwfQ.dRkWgsp6sE_m3ZgN-6VAd1BcJqZTw";',
      "test.ts"
    );
    assert.ok(findings.length >= 1);
    assert.ok(findings.some((f) => f.pattern === "JWT token"));
  });

  it("finds AWS access keys", () => {
    const findings = scanner.scanContent('aws_key = "AKIAIOSFODNN7EXAMPLE";', "test.ts");
    assert.ok(findings.length >= 1);
    assert.ok(findings.some((f) => f.pattern === "AWS access key"));
  });

  it("finds API key assignments", () => {
    const findings = scanner.scanContent('const API_KEY = "aBcDeFgHiJkLmNoPqRsTuVwXyZ12345";', "test.ts");
    assert.ok(findings.length >= 1);
    assert.ok(findings.some((f) => f.pattern === "API key assignment"));
  });

  it("finds password assignments", () => {
    const findings = scanner.scanContent('const password = "hunter2!superSecret123";', "test.ts");
    assert.ok(findings.length >= 1);
    assert.ok(findings.some((f) => f.pattern === "Password assignment"));
  });

  it("finds inline auth headers", () => {
    const findings = scanner.scanContent('Authorization: Bearer sk-AbCdefGhIjKlMnOpQrStUvWxYz123456;', "test.ts");
    assert.ok(findings.length >= 1);
    assert.ok(findings.some((f) => f.pattern === "Inline auth header"));
  });

  it("returns no findings for clean content", () => {
    const clean = 'const name = "hello";\nconst port = 3000;\nexport function add(a: number, b: number): number { return a + b; }';
    const findings = scanner.scanContent(clean, "clean.ts");
    assert.equal(findings.length, 0);
  });

  it("reports correct line numbers", () => {
    const content = "line1\nline2\nconst key = \"sk-AbCdefGhIjKlMnOpQrStUvWxYz123456\";\nline4";
    const findings = scanner.scanContent(content, "test.ts");
    const keyFinding = findings.find((f) => f.pattern === "OpenAI-format API key");
    assert.ok(keyFinding !== undefined);
    assert.equal(keyFinding!.lineNumber, 3);
  });

  it("reports findings with file path source", () => {
    const findings = scanner.scanContent("sk-test1234567890123456789012345678", "src/config.ts");
    const finding = findings[0];
    assert.equal(finding.filePath, "src/config.ts");
  });

  it("handles empty content", () => {
    const findings = scanner.scanContent("", "empty.ts");
    assert.equal(findings.length, 0);
  });

  it("handles content with only harmless patterns", () => {
    const content = 'export const NAME = "AI_OS";\nconst count = 42;';
    const findings = scanner.scanContent(content, "safe.ts");
    assert.equal(findings.length, 0);
  });

  it("finds Slack tokens", () => {
    const findings = scanner.scanContent('slack_token = "xoxb-123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx";', "test.ts");
    assert.ok(findings.some((f) => f.pattern === "Slack token"));
  });

  it("finds OAuth tokens in GitHub format", () => {
    const findings = scanner.scanContent('oauth = "gho_AbCdefGhIjKlMnOpQrStUvWxYz123456AbCd";', "test.ts");
    assert.ok(findings.some((f) => f.pattern === "GitHub OAuth token"));
  });

  it("finds medium-severity token assignments", () => {
    const findings = scanner.scanContent('const auth_secret = "aBcDeFgHiJkLmNoPqRsTuV";', "test.ts");
    assert.ok(findings.length >= 1);
  });

  it("Gracefully handles null credential ref for resolveCredential", () => {
    const freshRegistry = new AccountRegistry();
    assert.equal(freshRegistry.resolveCredential("nonexistent"), null);
  });

  it("resolveCredential returns null when no credential ref", () => {
    const freshRegistry = new AccountRegistry();
    const acct: AccountResource = {
      accountResourceId: "acct_no_cred",
      providerId: "test",
      accountIdentifier: "no-cred",
      authenticationMethod: "api_key",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    };
    freshRegistry.register(acct);
    assert.equal(freshRegistry.resolveCredential("acct_no_cred"), null);
  });

  it("resolveCredential returns null when env var not set", () => {
    const freshRegistry = new AccountRegistry();
    const acct: AccountResource = {
      accountResourceId: "acct_no_env",
      providerId: "test",
      accountIdentifier: "no-env",
      authenticationMethod: "api_key",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    };
    const cred: CredentialRef = {
      credentialRefId: "cred_no_env",
      providerId: "test",
      accountResourceId: "acct_no_env",
      secretBackend: "environment",
      secretName: "UNSET_ENV_VAR",
      scopeSummary: "test",
      createdAt: null,
      rotatedAt: null,
      enabled: true,
    };
    freshRegistry.register(acct, cred);
    assert.equal(freshRegistry.resolveCredential("acct_no_env"), null);
  });

  it("resolveCredential returns the value when env var exists", () => {
    const freshRegistry = new AccountRegistry();
    const acct: AccountResource = {
      accountResourceId: "acct_with_env",
      providerId: "test",
      accountIdentifier: "with-env",
      authenticationMethod: "api_key",
      policyStatus: "ALLOWED",
      enabled: true,
      availableModels: [],
      quota: null,
      lastPolicyVerification: null,
    };
    const cred: CredentialRef = {
      credentialRefId: "cred_with_env",
      providerId: "test",
      accountResourceId: "acct_with_env",
      secretBackend: "environment",
      secretName: "OPENAI_API_KEY",
      scopeSummary: "test",
      createdAt: null,
      rotatedAt: null,
      enabled: true,
    };
    process.env.OPENAI_API_KEY = "actual-key-value-secret";
    freshRegistry.register(acct, cred);
    assert.equal(freshRegistry.resolveCredential("acct_with_env"), "actual-key-value-secret");
    delete process.env.OPENAI_API_KEY;
  });
});

// ===========================================================================
// Section 4: SecurityScanner — scanFile integration
// ===========================================================================
describe("Phase 2.6 — SecurityScanner integration", () => {
  const scanner = new SecurityScanner();

  it("scanFile returns empty array for non-existent file", async () => {
    const findings = await scanner.scanFile("/nonexistent/path/file.txt");
    assert.equal(findings.length, 0);
  });

  it("scanFile returns findings for a real file with secrets", async () => {
    const fs = await import("node:fs/promises");
    const tmpDir = process.env.TEMP || "/tmp";
    const tmpFile = `${tmpDir}/test_secret_file_${Date.now()}.ts`;
    await fs.writeFile(tmpFile, 'const apiKey = "sk-test-secret-key-found-in-file-12345678";', "utf8");
    const findings = await scanner.scanFile(tmpFile);
    assert.ok(findings.length >= 1);
    await fs.unlink(tmpFile);
  });
});
