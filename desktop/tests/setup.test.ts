/**
 * AI OS Desktop — first-run provider setup (Phase 3).
 *
 * The setup flow is verified headlessly with a MemorySecretStore and an
 * injected fake probe: no real keys, no network, no Electron.
 *  - first-launch detection and completion states (fresh / completed /
 *    completed-with-none / existing external configuration)
 *  - save/skip semantics against the SecretStore + env bridge
 *  - connection probes: per-provider ok/failed/skipped, failures never
 *    crash, messages are redacted
 *  - secrets never appear in views, state files, validation output or errors
 */

import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile } from "node:fs/promises";
import { DesktopService } from "../service/appService.ts";
import { dispatch } from "../ipc/handlers.ts";
import { MemorySecretStore } from "../../src/core/credentialStore.ts";
import {
  ProviderCredentialStore,
  SETUP_CLOUD_PROVIDERS,
  setupFactFor,
} from "../../src/core/providerCredentials.ts";
import { SetupStateStore, SETUP_FILE } from "../../src/core/setupState.ts";
import { WORKSPACE_META_DIR } from "../../src/core/manifest.ts";

let ROOT_COUNTER = 0;

async function freshRoot(): Promise<string> {
  ROOT_COUNTER += 1;
  const root = join(tmpdir(), `aios_setup_${Date.now().toString(36)}_${ROOT_COUNTER}`);
  await mkdir(root, { recursive: true });
  return root;
}

const ENV_NAMES = SETUP_CLOUD_PROVIDERS.map((fact) => fact.envName);

/** Keep the test process env clean: snapshot before, restore after each test. */
const ENV_SNAPSHOT: Record<string, string | undefined> = {};
for (const name of ENV_NAMES) ENV_SNAPSHOT[name] = process.env[name];

afterEach(() => {
  for (const name of ENV_NAMES) {
    if (ENV_SNAPSHOT[name] === undefined) delete process.env[name];
    else process.env[name] = ENV_SNAPSHOT[name];
  }
});

const SECRET_SHAPES = ["sk-abcdefgh12345678", "AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ123456", "sk-ant-ab12cd34ef56gh78ij90kl12mn34op56qr78st90uv12wx34yz"];

function memoryCredentials(root: string): ProviderCredentialStore {
  return new ProviderCredentialStore(root, new MemorySecretStore());
}

interface TestDeps {
  probe?: (providerId: string, apiKey: string) => Promise<{ status: "ok" | "failed"; message: string }>;
}

async function serviceWith(deps: TestDeps = {}): Promise<DesktopService> {
  const root = await freshRoot();
  const s = new DesktopService(root, "phase2", undefined, {
    credentials: memoryCredentials(root),
    setupState: new SetupStateStore(root),
    probe:
      deps.probe ??
      (async (providerId, apiKey) => ({
        status: apiKey.length > 0 ? "ok" : "failed",
        message: apiKey.length > 0 ? "connected" : "empty key",
      })),
  });
  await s.start();
  return s;
}

describe("desktop setup — first-run state", () => {
  it("a fresh root reports first launch: not completed, every cloud provider and local runtime listed", async () => {
    const s = await serviceWith();
    const status = await s.setupStatus();
    assert.equal(status.completed, false);
    assert.equal(status.providers.length, 7);
    for (const provider of status.providers) {
      assert.ok(setupFactFor(provider.providerId), `known provider ${provider.providerId}`);
      assert.equal(provider.requiresKey, true);
      assert.equal(provider.configured, false);
    }
    assert.deepEqual(
      status.local.map((runtime) => runtime.runtimeId).sort(),
      ["lmstudio", "ollama"],
      "local runtimes are surfaced without a key requirement"
    );
    assert.ok(status.local.every((runtime) => runtime.requiresKey === false));
  });

  it("setup.status exposes only booleans and names — never secret values", async () => {
    const s = await serviceWith();
    const status = await s.setupStatus();
    const json = JSON.stringify(status);
    for (const shape of SECRET_SHAPES) {
      assert.ok(!json.includes(shape), `no secret shape in the status view: ${shape.slice(0, 12)}…`);
    }
    assert.ok(!/apiKey|token|secret/i.test(json), "view has no secret-shaped fields");
  });

  it("an externally configured provider (existing env var) is detected as configured", async () => {
    const s = await serviceWith();
    process.env.OPENAI_API_KEY = "sk-abcdefgh12345678";
    const status = await s.setupStatus();
    const openai = status.providers.find((provider) => provider.providerId === "openai");
    assert.ok(openai, "openai listed");
    assert.equal(openai?.configured, true);
    assert.equal(status.completed, false, "external env does not mark the setup complete");
  });

  it("markCompleted persists metadata only; setup.status then reports completed", async () => {
    const s = await serviceWith();
    await s.setupSave([{ providerId: "gemini", apiKey: "AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ123456" }], false);
    const status = await s.setupStatus();
    assert.equal(status.completed, true);
    assert.equal(status.storage, "session", "MemorySecretStore is reported honestly as session storage");
    const gemini = status.providers.find((provider) => provider.providerId === "gemini");
    assert.equal(gemini?.configured, true);
  });

  it("the setup state file contains no secret values — metadata only", async () => {
    const root = await freshRoot();
    const s = new DesktopService(root, "phase2", undefined, {
      credentials: memoryCredentials(root),
      setupState: new SetupStateStore(root),
    });
    await s.start();
    await s.setupSave([{ providerId: "deepseek", apiKey: SECRET_SHAPES[0] }], false);
    const raw = await readFile(join(root, WORKSPACE_META_DIR, SETUP_FILE), "utf8");
    assert.ok(!raw.includes(SECRET_SHAPES[0]), "setup.json never contains a key value");
    const state = JSON.parse(raw);
    assert.equal(state.completed, true);
    assert.deepEqual(state.configured, ["deepseek"]);
  });
});

describe("desktop setup — save & skip", () => {
  it("skip marks the flow completed and stores nothing", async () => {
    const s = await serviceWith();
    const view = await s.setupSave([], true);
    assert.equal(view.completed, true);
    assert.ok(view.providers.every((provider) => provider.configured === false));
    const status = await s.setupStatus();
    assert.equal(status.completed, true);
    for (const provider of status.providers) assert.equal(provider.configured, false);
  });

  it("an empty save (no skip) completes the flow with zero configured providers", async () => {
    const s = await serviceWith();
    const view = await s.setupSave([], false);
    assert.equal(view.completed, true);
    assert.ok(view.providers.every((provider) => provider.configured === false));
  });

  it("save stores keys in the SecretStore and bridges them into the environment", async () => {
    const s = await serviceWith();
    const key = SECRET_SHAPES[0];
    await s.setupSave([{ providerId: "openai", apiKey: key }], false);
    assert.equal(process.env.OPENAI_API_KEY, key, "adapters read the key from the environment (existing mechanism)");
    const status = await s.setupStatus();
    const openai = status.providers.find((provider) => provider.providerId === "openai");
    assert.equal(openai?.configured, true);
  });

  it("multiple providers can be configured in one save", async () => {
    const s = await serviceWith();
    const view = await s.setupSave(
      [
        { providerId: "anthropic", apiKey: SECRET_SHAPES[2] },
        { providerId: "groq", apiKey: SECRET_SHAPES[0] },
      ],
      false
    );
    assert.deepEqual(
      view.providers.filter((provider) => provider.configured).map((provider) => provider.providerId).sort(),
      ["anthropic", "groq"]
    );
    assert.equal(process.env.ANTHROPIC_API_KEY, SECRET_SHAPES[2]);
    assert.equal(process.env.GROQ_API_KEY, SECRET_SHAPES[0]);
  });

  it("save trims whitespace around keys", async () => {
    const s = await serviceWith();
    const key = SECRET_SHAPES[0];
    await s.setupSave([{ providerId: "mistral", apiKey: `  ${key}  ` }], false);
    assert.equal(process.env.MISTRAL_API_KEY, key);
  });

  it("save with an empty key clears an existing provider credential", async () => {
    const s = await serviceWith();
    await s.setupSave([{ providerId: "openai", apiKey: SECRET_SHAPES[0] }], false);
    assert.equal(process.env.OPENAI_API_KEY, SECRET_SHAPES[0]);
    await s.setupSave([{ providerId: "openai", apiKey: "" }], false);
    assert.ok(!process.env.OPENAI_API_KEY, "cleared provider leaves the environment");
    const status = await s.setupStatus();
    const openai = status.providers.find((provider) => provider.providerId === "openai");
    assert.equal(openai?.configured, false);
  });

  it("save with an unsupported provider is rejected with VALIDATION_FAILED", async () => {
    const s = await serviceWith();
    await assert.rejects(
      () => s.setupSave([{ providerId: "not-a-provider", apiKey: SECRET_SHAPES[0] }], false),
      (error: Error & { code?: string }) => error.code === "VALIDATION_FAILED"
    );
  });

  it("bridging never overwrites an external environment variable", async () => {
    const root = await freshRoot();
    process.env.OPENAI_API_KEY = "sk-EXTERNAL-REAL-KEY";
    const credentials = memoryCredentials(root);
    await credentials.init();
    await credentials.setSecret("openai", SECRET_SHAPES[0]);
    await credentials.bridgeToEnv();
    assert.equal(process.env.OPENAI_API_KEY, "sk-EXTERNAL-REAL-KEY", "external env is never overwritten by the bridge");
  });

  it("an explicit UI save does update the environment (deliberate user intent)", async () => {
    const s = await serviceWith();
    process.env.OPENAI_API_KEY = "sk-EXTERNAL-REAL-KEY";
    await s.setupSave([{ providerId: "openai", apiKey: SECRET_SHAPES[0] }], false);
    assert.equal(process.env.OPENAI_API_KEY, SECRET_SHAPES[0], "the user explicitly replaced the key");
  });

  it("save rebuilds the Core system so adapters pick up new keys", async () => {
    const s = await serviceWith();
    await s.setupSave([{ providerId: "openai", apiKey: SECRET_SHAPES[0] }], false);
    const models = await s.listModels();
    assert.ok(Array.isArray(models), "system still serves models after the save rebuild");
  });
});

describe("desktop setup — connection probes", () => {
  it("probe ok is reported per provider", async () => {
    const s = await serviceWith();
    const view = await s.setupConnections([{ providerId: "openai", apiKey: SECRET_SHAPES[0] }]);
    assert.equal(view.checks.length, 1);
    assert.equal(view.checks[0].providerId, "openai");
    assert.equal(view.checks[0].status, "ok");
  });

  it("a failing probe is reported without crashing and without the key in the message", async () => {
    const s = await serviceWith({
      probe: async (_providerId, _apiKey) => ({ status: "failed", message: `401 with key ${_apiKey} rejected` }),
    });
    const view = await s.setupConnections([{ providerId: "gemini", apiKey: SECRET_SHAPES[1] }]);
    assert.equal(view.checks.length, 1);
    assert.equal(view.checks[0].status, "failed");
    assert.ok(!view.checks[0].message.includes(SECRET_SHAPES[1]), "failed message never echoes the key");
  });

  it("a probe that throws is contained per provider and never crashes the call", async () => {
    const s = await serviceWith({
      probe: async () => {
        throw new Error("network exploded");
      },
    });
    const view = await s.setupConnections([
      { providerId: "openai", apiKey: SECRET_SHAPES[0] },
      { providerId: "anthropic", apiKey: SECRET_SHAPES[2] },
    ]);
    assert.equal(view.checks.length, 2);
    for (const check of view.checks) {
      assert.ok(["ok", "failed", "skipped"].includes(check.status), `honest status: ${check.status}`);
      assert.ok(!/[0-9A-Za-z_-]{20,}/u.test(check.message.replace("network exploded", "")), "no secret shapes in the contained message");
    }
  });

  it("empty keys are skipped as not configured", async () => {
    const s = await serviceWith();
    const view = await s.setupConnections([{ providerId: "openai", apiKey: "   " }]);
    assert.equal(view.checks[0].status, "skipped");
    assert.equal(view.checks[0].message, "not configured");
  });

  it("unknown providers are skipped as unsupported", async () => {
    const s = await serviceWith();
    const view = await s.setupConnections([{ providerId: "hacker-proxy", apiKey: SECRET_SHAPES[0] }]);
    assert.equal(view.checks[0].status, "skipped");
    assert.equal(view.checks[0].message, "unsupported provider");
  });

  it("the probe receives the exact trimmed key", async () => {
    const received: Array<{ providerId: string; apiKey: string }> = [];
    const s = await serviceWith({
      probe: async (providerId, apiKey) => {
        received.push({ providerId, apiKey });
        return { status: "ok", message: "connected" };
      },
    });
    await s.setupConnections([{ providerId: "groq", apiKey: `  ${SECRET_SHAPES[0]}  ` }]);
    assert.equal(received.length, 1);
    assert.equal(received[0].apiKey, SECRET_SHAPES[0]);
  });
});

describe("desktop setup — IPC validation", () => {
  it("setup.save validates apiKey strings: oversized keys are rejected", async () => {
    const s = await serviceWith();
    const huge = "x".repeat(513);
    const outcome = await dispatch(s, "setup.save", { providers: [{ providerId: "openai", apiKey: huge }] });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.equal(outcome.error.code, "VALIDATION_FAILED");
  });

  it("setup.save rejects non-string apiKey and unknown fields", async () => {
    const s = await serviceWith();
    const badTypes = await dispatch(s, "setup.save", { providers: [{ providerId: "openai", apiKey: 42 }] });
    assert.equal(badTypes.ok, false);
    const unknown = await dispatch(s, "setup.save", { providers: [{ providerId: "openai", apiKey: "k" }], endpoint: "https://evil.example" });
    assert.equal(unknown.ok, false);
  });

  it("setup.connections requires a providers array", async () => {
    const s = await serviceWith();
    const missing = await dispatch(s, "setup.connections", {});
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.error.code, "VALIDATION_FAILED");
  });

  it("setup.save accepts skip and omits providers entirely", async () => {
    const s = await serviceWith();
    const outcome = await dispatch(s, "setup.save", { skip: true });
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      const data = outcome.data as { completed: boolean };
      assert.equal(data.completed, true);
    }
  });

  it("setup.status dispatches with empty params and reports first launch", async () => {
    const s = await serviceWith();
    const outcome = await dispatch(s, "setup.status", {});
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      const data = outcome.data as { completed: boolean; providers: unknown[] };
      assert.equal(data.completed, false);
      assert.equal(data.providers.length, 7);
    }
  });
});

describe("desktop setup — secrets never leak", () => {
  it("serialized setup views never contain the key values that were saved", async () => {
    const s = await serviceWith();
    const key = SECRET_SHAPES[0];
    await s.setupSave([{ providerId: "openai", apiKey: key }], false);
    const statusJson = JSON.stringify(await s.setupStatus());
    const saveJson = JSON.stringify(await s.setupSave([], true));
    const connectionsJson = JSON.stringify(await s.setupConnections([{ providerId: "openai", apiKey: key }]));
    for (const json of [statusJson, saveJson, connectionsJson]) {
      assert.ok(!json.includes(key), "saved key never reappears in any view");
      assert.ok(!/sk-[A-Za-z0-9]{8,}|AIza[0-9A-Za-z]{8,}|-----BEGIN/iu.test(json), "no secret shapes in view JSON");
    }
  });

  it("IPC validation errors never echo apiKey values", async () => {
    const s = await serviceWith();
    const outcome = await dispatch(s, "setup.save", { providers: [{ providerId: "openai", apiKey: 42 }], badField: true });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      const errorText = `${outcome.error.code} ${outcome.error.message}`;
      assert.ok(!errorText.includes("42") && !errorText.includes("apiKey"), "validation errors do not echo values");
    }
  });

  it("the environment bridge never leaves a key in the setup state file", async () => {
    const root = await freshRoot();
    const s = new DesktopService(root, "phase2", undefined, {
      credentials: memoryCredentials(root),
      setupState: new SetupStateStore(root),
    });
    await s.start();
    const key = SECRET_SHAPES[1];
    await s.setupSave([{ providerId: "gemini", apiKey: key }], false);
    const raw = await readFile(join(root, WORKSPACE_META_DIR, SETUP_FILE), "utf8");
    assert.ok(!raw.includes(key.slice(0, 16)), "state file holds no key material");
  });
});
