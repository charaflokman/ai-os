/**
 * Phase 3.4 — Bounded, verifiable session memory.
 *
 * Compact, per-task memory entries persist across node executions of the same
 * run and are fed back into later prompts. The store is bounded (entry count
 * and total characters, oldest evicted first), every write is redacted, and a
 * SHA-256 digest over the serialized memory makes tampering detectable.
 *
 * Phase 6 — durability hardening. Persistence is atomic (temp + fsync +
 * rename); a corrupted store file is never silently overwritten: record()
 * fails closed so a torn write cannot be converted into valid-looking state,
 * and the digest path is unchanged.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { nowIso } from "./ids.ts";
import { estimateTokens } from "./tokenEstimator.ts";
import { redactSecrets } from "./tracing.ts";
import { readJsonStrict, writeJsonAtomic } from "./atomicStore.ts";

export interface MemoryEntry {
  id: string;
  taskId: string;
  nodeId: string;
  recordedAt: string;
  content: string;
}

export const DEFAULT_MAX_ENTRIES = 16;
export const DEFAULT_MAX_TOTAL_CHARS = 8_000;
const MEMORY_SECTION_BUDGET = 40;

export class SessionMemory {
  private readonly root: string;
  private readonly recordLocks = new Map<string, Promise<unknown>>();

  constructor(root: string) {
    this.root = root;
  }

  private file(taskId: string): string {
    return join(this.root, `${taskId}.memory.json`);
  }

  async read(taskId: string): Promise<MemoryEntry[]> {
    const result = await readJsonStrict<{ entries: MemoryEntry[] }>(this.file(taskId));
    if (!result.ok) return [];
    return Array.isArray(result.value.entries) ? result.value.entries : [];
  }

  /** True when the store file exists but is not valid JSON (corrupted/torn). */
  async isCorrupt(taskId: string): Promise<boolean> {
    const result = await readJsonStrict<unknown>(this.file(taskId));
    return result.ok === false && result.reason === "syntax";
  }

  async record(taskId: string, nodeId: string, content: string, options: { maxEntries?: number; maxTotalChars?: number } = {}): Promise<MemoryEntry> {
    const prior = this.recordLocks.get(taskId) ?? Promise.resolve();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    this.recordLocks.set(taskId, gate);
    await prior;
    try {
      return await this.recordUnlocked(taskId, nodeId, content, options);
    } finally {
      release();
      if (this.recordLocks.get(taskId) === gate) this.recordLocks.delete(taskId);
    }
  }

  private async recordUnlocked(taskId: string, nodeId: string, content: string, options: { maxEntries?: number; maxTotalChars?: number } = {}): Promise<MemoryEntry> {
    const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    const maxTotalChars = options.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS;
    const safeContent = redactSecrets(content.trim());
    if (!safeContent) throw new Error("session_memory: empty content after redaction");
    if (await this.isCorrupt(taskId)) {
      throw new Error(`session_memory_corrupted:${taskId}`);
    }
    const entries = await this.read(taskId);
    const entry: MemoryEntry = {
      id: `mem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      taskId,
      nodeId,
      recordedAt: nowIso(),
      content: safeContent,
    };
    entries.push(entry);
    let trimmed = entries;
    if (trimmed.length > maxEntries) {
      trimmed = trimmed.slice(trimmed.length - maxEntries);
    }
    while (trimmed.length > 1 && trimmed.reduce((sum, item) => sum + item.content.length, 0) > maxTotalChars) {
      trimmed.shift();
    }
    await mkdir(this.root, { recursive: true });
    await this.persist(taskId, trimmed);
    return entry;
  }

  private async persist(taskId: string, entries: MemoryEntry[]): Promise<void> {
    const digest = createHash("sha256").update(this.canonical(entries), "utf8").digest("hex");
    await writeJsonAtomic(this.file(taskId), { entries, digest });
  }

  private canonical(entries: MemoryEntry[]): string {
    return JSON.stringify(entries, Object.keys(entries[0] ?? {}).sort());
  }

  /** Deterministic prompt section for later nodes; oldest content dropped first. */
  render(taskId: string, budget: number = MEMORY_SECTION_BUDGET): string {
    const entries = this.readSync(taskId);
    if (entries.length === 0) return "";
    const parts = entries.map((entry) => `- [${entry.nodeId}] ${entry.content}`);
    const trimmed: string[] = [];
    let tokens = estimateTokens("## الذاكرة\n");
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      const candidate = trimmed.length > 0 ? `${parts[index]}\n${trimmed[0]}` : parts[index];
      if (tokens + estimateTokens(candidate) > budget) continue;
      trimmed.unshift(parts[index]);
      tokens += estimateTokens(parts[index]);
    }
    if (trimmed.length === 0) return "";
    return `## الذاكرة\n${trimmed.join("\n")}`;
  }

  private readSync(taskId: string): MemoryEntry[] {
    try {
      const parsed = JSON.parse(readFileSync(this.file(taskId), "utf8")) as { entries: MemoryEntry[] };
      return Array.isArray(parsed.entries) ? parsed.entries : [];
    } catch {
      return [];
    }
  }

  /** Stored digest over the serialized memory; mismatches after `verify` mean tampering. */
  async digest(taskId: string): Promise<string> {
    const result = await readJsonStrict<{ digest?: string }>(this.file(taskId));
    return result.ok && typeof result.value.digest === "string" ? result.value.digest : "";
  }

  async verify(taskId: string): Promise<boolean> {
    const result = await readJsonStrict<{ entries: MemoryEntry[]; digest?: string }>(this.file(taskId));
    if (!result.ok || typeof result.value.digest !== "string") return false;
    const entries = result.value.entries ?? [];
    const recomputed = createHash("sha256").update(this.canonical(entries), "utf8").digest("hex");
    return result.value.digest === recomputed;
  }
}
