/**
 * Phase 3.2 — Failure records and the bounded recovery loop.
 *
 * Every failed attempt (dispatch, execution, evaluation, recovery) is recorded
 * deterministically and persisted per task. Recovery is bounded: a node may be
 * re-attempted at most MAX_RECOVERY_ATTEMPTS times; each attempt escalates the
 * token budget but keeps all other behavior deterministic.
 *
 * Phase 6 — durability hardening. Atomic persistence (temp + fsync + rename);
 * record() fails closed on a corrupted ledger so torn writes are never
 * silently converted into an empty ledger; records are serialized per task.
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { nowIso } from "./ids.ts";
import { redactSecrets } from "./tracing.ts";
import type { RouteDecision } from "./types.ts";
import { readJsonStrict, writeJsonAtomic } from "./atomicStore.ts";

export type FailurePhase = "dispatch" | "execution" | "evaluation" | "recovery" | "planning";

export interface FailureRecord {
  recordId: string;
  taskId: string;
  nodeId: string;
  phase: FailurePhase;
  code: string;
  message: string;
  route: RouteDecision | null;
  attempt: number;
  /**
   * Phase 8 — execution-run grouping (same id as the trace `runId`), so
   * retry/fallback/recovery sequences are attributable to a single run.
   */
  runId?: string | null;
  timestamp: string;
}

export const MAX_RECOVERY_ATTEMPTS = 2;

export class FailureLedger {
  private readonly root: string;
  private readonly recordLocks = new Map<string, Promise<unknown>>();

  constructor(root: string) {
    this.root = root;
  }

  private file(taskId: string): string {
    return join(this.root, `${taskId}.failures.json`);
  }

  async record(record: Omit<FailureRecord, "recordId" | "timestamp">): Promise<FailureRecord> {
    const prior = this.recordLocks.get(record.taskId) ?? Promise.resolve();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    this.recordLocks.set(record.taskId, gate);
    await prior;
    try {
      return await this.recordUnlocked(record);
    } finally {
      release();
      if (this.recordLocks.get(record.taskId) === gate) this.recordLocks.delete(record.taskId);
    }
  }

  private async recordUnlocked(record: Omit<FailureRecord, "recordId" | "timestamp">): Promise<FailureRecord> {
    const full: FailureRecord = {
      ...record,
      recordId: `failure_${record.taskId}_${record.nodeId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: nowIso(),
      message: redactSecrets(record.message),
      route: record.route ? { ...record.route } : null,
    };
    if (await this.isCorrupt(record.taskId)) {
      throw new Error(`failure_ledger_corrupted:${record.taskId}`);
    }
    const ledger = await this.read(record.taskId);
    ledger.push(full);
    await mkdir(this.root, { recursive: true });
    await writeJsonAtomic(this.file(record.taskId), ledger);
    return full;
  }

  /** True when the ledger file exists but is not valid JSON (corrupted/torn). */
  async isCorrupt(taskId: string): Promise<boolean> {
    const result = await readJsonStrict<unknown>(this.file(taskId));
    return result.ok === false && result.reason === "syntax";
  }

  async read(taskId: string): Promise<FailureRecord[]> {
    const result = await readJsonStrict<unknown>(this.file(taskId));
    if (!result.ok) return [];
    return Array.isArray(result.value) ? (result.value as FailureRecord[]) : [];
  }

  async listAll(): Promise<FailureRecord[]> {
    const { readdir } = await import("node:fs/promises");
    try {
      const files = await readdir(this.root);
      const records: FailureRecord[] = [];
      for (const file of files) {
        if (!file.endsWith(".failures.json")) continue;
        const taskId = file.replace(/\.failures\.json$/u, "");
        records.push(...(await this.read(taskId)));
      }
      return records;
    } catch {
      return [];
    }
  }
}

/** Deterministic recovery escalation: grow the budget, keep everything else identical. */
export function recoveryBudget(originalTokens: number, attempt: number): number {
  const factor = 1 + attempt * 0.5;
  return Math.max(1, Math.round(originalTokens * factor));
}
