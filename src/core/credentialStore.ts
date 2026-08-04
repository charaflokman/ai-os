import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { WORKSPACE_META_DIR } from "./manifest.ts";

/**
 * Phase 16 — minimal secret-at-rest storage (Windows).
 *
 * Only ONE secret class is stored here: the Google OAuth refresh token for
 * the local user identity. AI-provider credentials are NEVER stored — they
 * stay in the environment (the existing CredentialResolver mechanism); this
 * module never sees them.
 *
 * Honest contract:
 *  - MemorySecretStore: in-process Map. Explicitly NON-persistent. Used by
 *    tests and as the documented fallback when DPAPI is unavailable.
 *  - DpapiSecretStore: Windows DPAPI (CryptProtectData, CurrentUser scope)
 *    via a one-shot PowerShell invocation. The secret travels over the
 *    process stdin/stdout pipes only — never on a command line, never in a
 *    log. Files are stored under `<workspace>/.ai-os/secretstore/`.
 *  - When neither applies, callers must not persist tokens at all
 *    (documented limitation, never a fake "secure" claim).
 *
 * base64 is transport encoding, NOT encryption: encryption is performed by
 * DPAPI. Nothing here ever logs a value.
 */

export type SecretStoreBackend = "memory" | "dpapi" | "unavailable";

export interface SecretStore {
  readonly backend: SecretStoreBackend;
  available: boolean;
  /**
   * Async availability probe (DPAPI runs a real child-process check; memory
   * stores resolve immediately). Callers that persist tokens MUST await this
   * before writing; `available` alone only reflects the last known state.
   */
  probe?(): Promise<boolean>;
  set(key: string, value: string): Promise<void>;
  get(key: string): Promise<string | null>;
  delete(key: string): Promise<void>;
}

export const SECRET_STORE_DIR = "secretstore";

export class MemorySecretStore implements SecretStore {
  readonly backend: SecretStoreBackend = "memory";
  readonly available = true;
  private readonly values = new Map<string, string>();

  async set(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }
}

export type PowerShellRunner = (script: string, input: string) => Promise<string>;

const DPAPI_PROTECT_SCRIPT = [
  "Add-Type -AssemblyName System.Security",
  "$plain = [Console]::In.ReadToEnd()",
  "$protected = [System.Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($plain), $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "[Console]::Out.Write([Convert]::ToBase64String($protected))",
].join("; ");

const DPAPI_UNPROTECT_SCRIPT = [
  "Add-Type -AssemblyName System.Security",
  "$b64 = ([Console]::In.ReadToEnd()).Trim()",
  "$bytes = [Convert]::FromBase64String($b64)",
  "$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "[Console]::Out.Write([Text.Encoding]::UTF8.GetString($plain))",
].join("; ");

function encodedCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

async function defaultPowerShellRunner(script: string, input: string): Promise<string> {
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand(script)], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const exitCode = await new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
  if (exitCode !== 0) {
    throw new Error(`dpapi_failed:exit_${exitCode}`);
  }
  return stdout;
}

/**
 * Windows DPAPI-backed store (CurrentUser scope). `runPowerShell` is
 * injectable for tests; production uses the default runner. Availability is
 * probed lazily and cached — on non-Windows platforms this store reports
 * `available === false` and callers must fall back to session-only handling.
 */
export class DpapiSecretStore implements SecretStore {
  readonly backend: SecretStoreBackend = "dpapi";
  private availability: boolean | null = null;
  private initialization: Promise<boolean> | null = null;
  private readonly root: string;
  private readonly runPowerShell: PowerShellRunner;

  constructor(root: string, runPowerShell: PowerShellRunner = defaultPowerShellRunner) {
    this.root = root;
    this.runPowerShell = runPowerShell;
  }

  /** Last known availability. False until probed — callers must await probe(). */
  get available(): boolean {
    return this.availability === true;
  }

  probe(): Promise<boolean> {
    if (this.availability !== null) return Promise.resolve(this.availability);
    if (process.platform !== "win32") {
      this.availability = false;
      return Promise.resolve(false);
    }
    if (!this.initialization) {
      this.initialization = this.runPowerShell("exit 0", "")
        .then(() => {
          this.availability = true;
          return true;
        })
        .catch(() => {
          this.availability = false;
          return false;
        });
    }
    return this.initialization;
  }

  private filePath(key: string): string {
    const digest = createHash("sha256").update(key).digest("hex");
    return join(this.root, WORKSPACE_META_DIR, SECRET_STORE_DIR, `${digest}.bin`);
  }

  async set(key: string, value: string): Promise<void> {
    if (!(await this.probe())) throw new Error("dpapi_unavailable");
    const dir = join(this.root, WORKSPACE_META_DIR, SECRET_STORE_DIR);
    await mkdir(dir, { recursive: true });
    const protectedBase64 = await this.runPowerShell(DPAPI_PROTECT_SCRIPT, value);
    await writeFile(this.filePath(key), protectedBase64.trim(), "utf8");
  }

  async get(key: string): Promise<string | null> {
    if (!(await this.probe())) return null;
    try {
      const protectedBase64 = (await readFile(this.filePath(key), "utf8")).trim();
      if (protectedBase64.length === 0) return null;
      const plain = await this.runPowerShell(DPAPI_UNPROTECT_SCRIPT, protectedBase64);
      return plain.trim();
    } catch (error) {
      if (isFileMissing(error)) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    if (!(await this.probe())) return;
    try {
      await rm(this.filePath(key), { force: true });
    } catch {
      // best-effort: a stale secret cleared by grace of the OS is acceptable
    }
  }
}

function isFileMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}
