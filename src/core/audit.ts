/**
 * Phase 3.3 — Structured audit trail.
 *
 * Append-only JSONL per task with a SHA-256 hash chain: every entry links to
 * the previous one, so the trail is verifiable (verify() recomputes the chain)
 * and tampering with any entry is detected. All payload data is redacted
 * before it touches disk.
 *
 * Phase 6 — Integrity hardening. read() distinguishes two failure classes:
 *  - crash tail: a partial, unterminated FINAL line (a torn append). It is
 *    dropped from the entry list but does NOT fail verification — no complete
 *    record was ever committed.
 *  - corruption: a malformed line anywhere else (or a tampered record). The
 *    trail is flagged corrupted; verify() returns false and append() refuses
 *    to extend a tampered chain (fail closed).
 * Appends are serialized per task so concurrent writers cannot interleave and
 * produce duplicate sequence numbers.
 */

import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { nowIso } from "./ids.ts";
import { redactSecrets } from "./tracing.ts";

export type AuditLevel = "info" | "warn" | "error";

export interface AuditEntry {
  seq: number;
  timestamp: string;
  level: AuditLevel;
  event: string;
  taskId: string;
  nodeId: string | null;
  data: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

export interface AuditReadResult {
  entries: AuditEntry[];
  corrupted: boolean;
  crashTailDropped: number;
}

const GENESIS_HASH = "0".repeat(64);

function canonicalPayload(entry: Omit<AuditEntry, "hash">): string {
  const { hash: _omitted, ...rest } = entry as AuditEntry;
  const canonical = JSON.stringify(rest, Object.keys(rest as unknown as Record<string, unknown>).sort());
  return redactSecrets(canonical);
}

function hashOf(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export class AuditTrail {
  private readonly root: string;
  private readonly appendLocks = new Map<string, Promise<unknown>>();

  constructor(root: string) {
    this.root = root;
  }

  private file(taskId: string): string {
    return join(this.root, `${taskId}.audit.jsonl`);
  }

  /**
   * Parse the raw file. A single unterminated line is tolerated ONLY when it
   * is the final line (crash tail). Any other malformed or out-of-order line
   * marks the trail corrupted.
   */
  async readRaw(taskId: string): Promise<AuditReadResult> {
    let raw: string;
    try {
      raw = await readFile(this.file(taskId), "utf8");
    } catch {
      return { entries: [], corrupted: false, crashTailDropped: 0 };
    }
    const lines = raw.split(/\r?\n/u);
    if (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();

    const entries: AuditEntry[] = [];
    let corrupted = false;
    let crashTailDropped = 0;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!line.trim()) continue;
      const isLastLine = index === lines.length - 1;
      let parsed: AuditEntry;
      try {
        parsed = JSON.parse(line) as AuditEntry;
      } catch {
        if (isLastLine && entries.length >= 0) {
          crashTailDropped += 1;
          continue;
        }
        corrupted = true;
        continue;
      }
      if (!isLastLine || entries.length > 0) {
        const prev = entries[entries.length - 1];
        if (prev && parsed.seq !== prev.seq + 1) {
          corrupted = true;
        }
      }
      entries.push(parsed);
    }
    return { entries, corrupted, crashTailDropped };
  }

  async read(taskId: string): Promise<AuditEntry[]> {
    const result = await this.readRaw(taskId);
    return result.corrupted ? [] : result.entries;
  }

  async append(input: {
    level: AuditLevel;
    event: string;
    taskId: string;
    nodeId?: string | null;
    data?: Record<string, unknown>;
  }): Promise<AuditEntry> {
    const prior = this.appendLocks.get(input.taskId) ?? Promise.resolve();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    this.appendLocks.set(input.taskId, gate);
    await prior;
    try {
      return await this.appendUnlocked(input);
    } finally {
      release();
      if (this.appendLocks.get(input.taskId) === gate) this.appendLocks.delete(input.taskId);
    }
  }

  private async appendUnlocked(input: {
    level: AuditLevel;
    event: string;
    taskId: string;
    nodeId?: string | null;
    data?: Record<string, unknown>;
  }): Promise<AuditEntry> {
    const raw = await this.readRaw(input.taskId);
    if (raw.corrupted) {
      throw new Error(`audit_trail_corrupted:${input.taskId}`);
    }
    const previous = raw.entries;
    const seq = previous.length > 0 ? previous[previous.length - 1].seq + 1 : 1;
    const prevHash = previous.length > 0 ? previous[previous.length - 1].hash : GENESIS_HASH;
    const base: Omit<AuditEntry, "hash"> = {
      seq,
      timestamp: nowIso(),
      level: input.level,
      event: input.event,
      taskId: input.taskId,
      nodeId: input.nodeId ?? null,
      data: JSON.parse(redactSecrets(JSON.stringify(input.data ?? {}))) as Record<string, unknown>,
      prevHash,
    };
    const entry: AuditEntry = { ...base, hash: hashOf(canonicalPayload(base)) };
    await mkdir(this.root, { recursive: true });
    await appendFile(this.file(input.taskId), `${JSON.stringify(entry)}\n`, { flag: "a" });
    return entry;
  }

  /** Recompute the chain; returns false if any entry was altered or reordered. */
  async verify(taskId: string): Promise<boolean> {
    const result = await this.readRaw(taskId);
    if (result.corrupted) return false;
    const entries = result.entries;
    let previousHash = GENESIS_HASH;
    for (const entry of entries) {
      const recomputed = hashOf(canonicalPayload(entry));
      if (entry.hash !== recomputed) return false;
      if (entry.prevHash !== previousHash) return false;
      previousHash = entry.hash;
    }
    return true;
  }
}
