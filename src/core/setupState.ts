/**
 * AI OS Desktop — first-run setup state.
 *
 * Persists ONLY setup metadata (no secrets): whether the user completed the
 * first-run provider configuration, when, which providers were configured
 * and which secret backend holds the credential values. The values
 * themselves live in the SecretStore (DPAPI) or the process environment —
 * never in this file.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WORKSPACE_META_DIR } from "./manifest.ts";

export type SetupStorageBackend = "dpapi" | "session";

export interface SetupStateFile {
  completed: boolean;
  completedAt: string | null;
  configured: string[];
  storage: SetupStorageBackend;
}

export const SETUP_FILE = "setup.json";

const EMPTY_STATE: SetupStateFile = {
  completed: false,
  completedAt: null,
  configured: [],
  storage: "session",
};

export class SetupStateStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async read(): Promise<SetupStateFile> {
    try {
      const raw = await readFile(this.setupPath(), "utf8");
      const parsed = JSON.parse(raw) as Partial<SetupStateFile>;
      return {
        completed: parsed.completed === true,
        completedAt: typeof parsed.completedAt === "string" ? parsed.completedAt : null,
        configured: Array.isArray(parsed.configured) ? parsed.configured.filter((id): id is string => typeof id === "string") : [],
        storage: parsed.storage === "dpapi" ? "dpapi" : "session",
      };
    } catch {
      return { ...EMPTY_STATE };
    }
  }

  async markCompleted(configured: string[], storage: SetupStorageBackend): Promise<SetupStateFile> {
    const state: SetupStateFile = {
      completed: true,
      completedAt: new Date().toISOString(),
      configured: [...new Set(configured)].sort(),
      storage,
    };
    await mkdir(join(this.root, WORKSPACE_META_DIR), { recursive: true });
    await writeFile(this.setupPath(), JSON.stringify(state, null, 2), "utf8");
    return state;
  }

  private setupPath(): string {
    return join(this.root, WORKSPACE_META_DIR, SETUP_FILE);
  }
}
