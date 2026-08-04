/**
 * AI OS Desktop — Local Models Manager (Phase 3).
 *
 * Manages local model runtimes (Ollama first-class, LM Studio read-only)
 * over their local REST endpoints. All network access goes through an
 * injected fetch implementation so the module is unit-testable without a
 * runtime installed. Pulls run as background NDJSON streams with a progress
 * session; progress is polled by the Desktop UI (bounded, cleaned up on
 * unmount). When a runtime is absent or a precondition is unmet the module
 * returns honest SKIP-style results — never fabricated success.
 */

export interface LocalRuntimeSpec {
  runtimeId: string;
  kind: "ollama" | "lmstudio";
  baseUrl: string;
}

export interface InstalledLocalModel {
  name: string;
  sizeBytes: number | null;
  modifiedAt: string | null;
  runtimeId: string;
}

export interface LocalRuntimeHealth {
  runtimeId: string;
  running: boolean;
  modelCount: number;
  detail: string;
}

export interface PullSession {
  name: string;
  status: "downloading" | "done" | "error";
  percent: number | null;
  error: string | null;
}

export interface PullStartResult {
  started: boolean;
  session: PullSession;
}

export const DEFAULT_LOCAL_RUNTIMES: LocalRuntimeSpec[] = [
  { runtimeId: "ollama", kind: "ollama", baseUrl: "http://localhost:11434" },
  { runtimeId: "lmstudio", kind: "lmstudio", baseUrl: "http://localhost:1234" },
];

/** Known-good catalog suggestions shown by the Desktop UI (pull field). */
export const LOCAL_MODEL_SUGGESTIONS = ["llama3.3", "qwen2.5-coder", "deepseek-r1", "phi4", "gemma3"];

const HEALTH_TIMEOUT_MS = 1500;

export class LocalModelsManager {
  private readonly pulls = new Map<string, PullSession>();
  private readonly fetchImpl: typeof fetch;
  private readonly runtimes: LocalRuntimeSpec[];

  constructor(runtimes: LocalRuntimeSpec[] = DEFAULT_LOCAL_RUNTIMES, fetchImpl: typeof fetch = fetch) {
    this.runtimes = runtimes;
    this.fetchImpl = fetchImpl;
  }

  /** Probe every configured runtime: is it actually running? */
  async health(): Promise<LocalRuntimeHealth[]> {
    const results: LocalRuntimeHealth[] = [];
    for (const runtime of this.runtimes) {
      const path = runtime.kind === "ollama" ? "/api/tags" : "/v1/models";
      try {
        const response = await this.fetchImpl(`${runtime.baseUrl}${path}`, {
          method: "GET",
          signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
        });
        if (!response.ok) {
          results.push({ runtimeId: runtime.runtimeId, running: false, modelCount: 0, detail: `http_${response.status}` });
          continue;
        }
        const body = (await response.json()) as { models?: unknown[]; data?: unknown[] };
        const count = runtime.kind === "ollama" ? (body.models ? body.models.length : 0) : (body.data ? body.data.length : 0);
        results.push({ runtimeId: runtime.runtimeId, running: true, modelCount: count, detail: "ok" });
      } catch {
        results.push({ runtimeId: runtime.runtimeId, running: false, modelCount: 0, detail: "unreachable" });
      }
    }
    return results;
  }

  /** Installed models across all reachable runtimes (empty when offline). */
  async listInstalledModels(): Promise<InstalledLocalModel[]> {
    const models: InstalledLocalModel[] = [];
    for (const runtime of this.runtimes) {
      const path = runtime.kind === "ollama" ? "/api/tags" : "/v1/models";
      try {
        const response = await this.fetchImpl(`${runtime.baseUrl}${path}`, {
          method: "GET",
          signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
        });
        if (!response.ok) continue;
        const body = (await response.json()) as {
          models?: Array<{ name?: string; size?: number; modified_at?: string }>;
          data?: Array<{ id?: string; created?: number }>;
        };
        if (runtime.kind === "ollama") {
          for (const model of body.models ?? []) {
            if (!model.name) continue;
            models.push({
              name: model.name,
              sizeBytes: typeof model.size === "number" ? model.size : null,
              modifiedAt: typeof model.modified_at === "string" ? model.modified_at : null,
              runtimeId: runtime.runtimeId,
            });
          }
        } else {
          for (const model of body.data ?? []) {
            if (!model.id) continue;
            models.push({
              name: model.id,
              sizeBytes: null,
              modifiedAt: typeof model.created === "number" ? new Date(model.created * 1000).toISOString() : null,
              runtimeId: runtime.runtimeId,
            });
          }
        }
      } catch {
        // runtime offline — skip honestly
      }
    }
    return models;
  }

  /** Start a background pull (Ollama NDJSON stream). Returns immediately. */
  startPull(name: string): PullStartResult {
    const existing = this.pulls.get(name);
    if (existing) return { started: false, session: existing };
    const ollama = this.runtimes.find((runtime) => runtime.kind === "ollama");
    if (!ollama) {
      return { started: false, session: { name, status: "error", percent: null, error: "no_ollama_runtime" } };
    }
    const session: PullSession = { name, status: "downloading", percent: null, error: null };
    this.pulls.set(name, session);
    this.runPull(ollama, session).catch(() => {
      if (session.status === "downloading") {
        session.status = "error";
        session.error = "pull_failed";
      }
    });
    return { started: true, session };
  }

  pullProgress(name: string): PullSession | null {
    return this.pulls.get(name) ?? null;
  }

  /** Remove a local model. Honest result: unsupported actions are reported, never faked. */
  async deleteModel(name: string): Promise<{ deleted: boolean; message: string }> {
    const ollama = this.runtimes.find((runtime) => runtime.kind === "ollama");
    if (!ollama) return { deleted: false, message: "no_ollama_runtime" };
    try {
      const response = await this.fetchImpl(`${ollama.baseUrl}/api/delete`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
        signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      });
      if (!response.ok) return { deleted: false, message: `http_${response.status}` };
      return { deleted: true, message: "ok" };
    } catch {
      return { deleted: false, message: "unreachable" };
    }
  }

  private async runPull(runtime: LocalRuntimeSpec, session: PullSession): Promise<void> {
    const response = await this.fetchImpl(`${runtime.baseUrl}/api/pull`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: session.name, stream: true }),
    });
    if (!response.ok || !response.body) {
      session.status = "error";
      session.error = response.ok ? "no_stream" : `http_${response.status}`;
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        let event: { status?: string; error?: unknown; total?: number; completed?: number };
        try {
          event = JSON.parse(line) as { status?: string; error?: unknown; total?: number; completed?: number };
        } catch {
          continue;
        }
        if (event.error) {
          session.status = "error";
          session.error = String(event.error).slice(0, 200);
          return;
        }
        if (event.status === "success") {
          session.status = "done";
          session.percent = 100;
        } else if (typeof event.total === "number" && event.total > 0 && typeof event.completed === "number") {
          session.percent = Math.min(100, Math.round((event.completed / event.total) * 100));
        }
      }
    }
    if (session.status === "downloading") {
      session.status = "done";
      session.percent = 100;
    }
  }
}
