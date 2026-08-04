import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { RunTrace } from "./types.ts";
import { DEFAULT_WORKSPACE_ROOT } from "./workspace.ts";
import { writeTextAtomic } from "./atomicStore.ts";

/**
 * Phase 8 — trace retention policy. Traces are diagnostic (the tamper-evident
 * audit trail is the required history and is intentionally unbounded);
 * per-task traces are capped to the newest TRACE_MAX_ENTRIES_PER_TASK entries,
 * oldest dropped first. The cap is applied atomically so a crash can never
 * leave a torn trace file.
 */
export const TRACE_MAX_ENTRIES_PER_TASK = 200;

const secretPatterns = [
  /sk-[A-Za-z0-9_-]{8,}/gu,
  /AIza[0-9A-Za-z_-]{20,}/gu,
  /AKIA[0-9A-Z]{16}/g,
  /ghp_[A-Za-z0-9_-]{20,}/g,
  /gho_[A-Za-z0-9_-]{20,}/g,
  /xox[baprs]-[A-Za-z0-9_-]{10,}/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /-----BEGIN (?:RSA |OPENSSH |EC |)PRIVATE KEY-----[\s\S]+?-----END (?:RSA |OPENSSH |EC |)PRIVATE KEY-----/gu
];

const keyValueSecretPattern = /((?:["']?(?:api[_-]?key|apikey|api_key|password|passwd|pwd|token|secret|auth)["']?\s*[:=]\s*))(?:"[^"{}\[\]]{6,}"|'[^'{}[\]]{6,}'|[A-Za-z0-9._~+/=-]{8,})/giu;

export function redactSecrets(value: string): string {
  const withPlain = secretPatterns.reduce((text, pattern) => text.replace(pattern, "[REDACTED]"), value);
  return withPlain.replace(keyValueSecretPattern, (match, prefix: string) => {
    const valueStart = match[prefix.length];
    const quoted = valueStart === '"' || valueStart === "'";
    return `${prefix}${quoted ? '"[REDACTED]"' : "[REDACTED]"}`;
  });
}

export class LocalTraceStore {
  private readonly root: string;

  constructor(root = DEFAULT_WORKSPACE_ROOT) {
    this.root = root;
  }

  async record(trace: RunTrace): Promise<void> {
    const dir = join(this.root, trace.taskId, "traces");
    await mkdir(dir, { recursive: true });
    const redacted = JSON.parse(redactSecrets(JSON.stringify(trace))) as RunTrace;
    const path = join(dir, "trace.jsonl");
    const lines = await readLines(path);
    lines.push(JSON.stringify(redacted));
    const kept = lines.length > TRACE_MAX_ENTRIES_PER_TASK ? lines.slice(lines.length - TRACE_MAX_ENTRIES_PER_TASK) : lines;
    await writeTextAtomic(path, `${kept.join("\n")}\n`);
  }

  async read(taskId: string): Promise<RunTrace[]> {
    const path = join(this.root, taskId, "traces", "trace.jsonl");
    const content = await readLines(path);
    return content.map((line) => JSON.parse(line) as RunTrace);
  }
}

async function readLines(path: string): Promise<string[]> {
  const { readFile } = await import("node:fs/promises");
  const content = await readFile(path, "utf8").catch(() => "");
  return content.trim() ? content.trim().split("\n") : [];
}
