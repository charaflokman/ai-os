import { randomUUID } from "node:crypto";
import { redactSecrets } from "./tracing.ts";
import { readJsonStrict, writeJsonAtomic } from "./atomicStore.ts";

export type MemoryType =
  | "USER_PREFERENCE"
  | "USER_PROFILE"
  | "WORKFLOW_PREFERENCE"
  | "TASK_PATTERN"
  | "SUCCESS_PATTERN"
  | "FAILURE_PATTERN"
  | "PROJECT_CONTEXT"
  | "IMPORTANT_FACT";

export type MemoryScope = "USER" | "PROJECT" | "TASK" | "AGENT" | "WORKFLOW";

export type MemoryConfidence = "UNKNOWN" | "LOW" | "MEDIUM" | "HIGH" | "CONFIRMED";

export type MemorySource = "USER" | "TASK" | "AGENT" | "SYSTEM" | "OBSERVATION" | "WORKFLOW";

export type MemoryClassification = "PUBLIC" | "PRIVATE" | "SENSITIVE" | "SYSTEM";

export interface MemoryEntry {
  id: string;
  type: MemoryType;
  content: string;
  source: MemorySource;
  confidence: MemoryConfidence;
  createdAt: string;
  updatedAt: string;
  importance: number; // 1 to 10
  tags: string[];
  scope: MemoryScope;
  classification?: MemoryClassification;
}

/**
 * MemoryStore — personal memory database for JARVIS.
 *
 * Securely persists memory to disk atomically, shielding keys and raw
 * secrets from entering the store, calculating dynamic importances, and
 * providing structured retrieval APIs.
 */
export class MemoryStore {
  private readonly filePath: string;
  private entries: MemoryEntry[] = [];

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  /**
   * Load memories from the JSON store.
   * If the file is missing or corrupted, it initializes empty.
   */
  async load(): Promise<void> {
    const result = await readJsonStrict<MemoryEntry[]>(this.filePath);
    if (result.ok) {
      this.entries = result.value;
    } else {
      this.entries = [];
    }
  }

  /**
   * Save memories atomically to the JSON store.
   */
  async save(): Promise<void> {
    await writeJsonAtomic(this.filePath, this.entries);
  }

  /**
   * Check if content contains any potential raw secret.
   * This is a fail-closed guard preventing keys, passwords, and tokens from entering memory.
   */
  private isSecretOrCredential(content: string): boolean {
    const redacted = redactSecrets(content);
    if (redacted.includes("[REDACTED]")) {
      return true;
    }
    // Strict pattern matching for explicit passwords or token literals
    const secretKeywords = /\b(password|passwd|api_key|apikey|secret_key|private_key|auth_token|client_secret)\b/iu;
    if (secretKeywords.test(content) && content.includes(":") || content.includes("=")) {
      return true;
    }
    return false;
  }

  /**
   * Calculates a heuristic-based importance score (1 to 10) for a memory entry.
   */
  public calculateImportance(entry: Omit<MemoryEntry, "id" | "createdAt" | "updatedAt">): number {
    let score = 5; // default base importance

    // Factor 1: Explicit user instruction
    if (entry.source === "USER") score += 2;

    // Factor 2: High confidence
    if (entry.confidence === "CONFIRMED") score += 2;
    if (entry.confidence === "HIGH") score += 1;

    // Factor 3: Type relevance
    if (entry.type === "USER_PREFERENCE" || entry.type === "WORKFLOW_PREFERENCE") score += 1;

    // Factor 4: Recency/explicit tag count
    if (entry.tags.length > 3) score += 1;

    // Clamp score to [1, 10]
    return Math.max(1, Math.min(10, score));
  }

  /**
   * Create a new memory entry.
   * Throws if content contains any credentials or secrets.
   */
  async createEntry(
    data: Omit<MemoryEntry, "id" | "createdAt" | "updatedAt" | "importance" | "classification"> & { importance?: number; classification?: MemoryClassification }
  ): Promise<MemoryEntry> {
    const cleanContent = data.content.trim();
    if (this.isSecretOrCredential(cleanContent)) {
      throw new Error("Security block: Content contains credentials, API keys, or sensitive patterns and is rejected from long-term memory.");
    }

    const now = new Date().toISOString();
    const entry: MemoryEntry = {
      id: `mem_${randomUUID()}`,
      type: data.type,
      content: redactSecrets(cleanContent),
      source: data.source,
      confidence: data.confidence,
      createdAt: now,
      updatedAt: now,
      importance: data.importance ?? this.calculateImportance(data as any),
      tags: data.tags.map((t) => t.toLowerCase().trim()),
      scope: data.scope,
      classification: data.classification ?? "PRIVATE",
    };

    this.entries.push(entry);
    await this.save();
    return entry;
  }

  /**
   * Update an existing memory entry.
   * Throws if updated content contains credentials or secrets.
   */
  async updateEntry(
    id: string,
    patch: Partial<Omit<MemoryEntry, "id" | "createdAt" | "updatedAt" | "importance">> & { importance?: number }
  ): Promise<MemoryEntry | undefined> {
    const entryIndex = this.entries.findIndex((e) => e.id === id);
    if (entryIndex === -1) {
      return undefined;
    }

    const current = this.entries[entryIndex];
    const newContent = patch.content !== undefined ? patch.content.trim() : current.content;

    if (patch.content !== undefined && this.isSecretOrCredential(newContent)) {
      throw new Error("Security block: Content update contains credentials, API keys, or sensitive patterns and is rejected.");
    }

    const now = new Date().toISOString();
    const updated: MemoryEntry = {
      ...current,
      ...patch,
      content: patch.content !== undefined ? redactSecrets(newContent) : current.content,
      tags: patch.tags !== undefined ? patch.tags.map((t) => t.toLowerCase().trim()) : current.tags,
      importance: patch.importance ?? current.importance,
      updatedAt: now,
    };

    this.entries[entryIndex] = updated;
    await this.save();
    return updated;
  }

  /**
   * Delete a memory entry.
   */
  async deleteEntry(id: string): Promise<boolean> {
    const entryIndex = this.entries.findIndex((e) => e.id === id);
    if (entryIndex === -1) {
      return false;
    }
    this.entries.splice(entryIndex, 1);
    await this.save();
    return true;
  }

  /**
   * Retrieves memories matching specific filters.
   */
  getRelevantMemories(filters: {
    scope?: MemoryScope;
    tags?: string[];
    type?: MemoryType;
    thresholdImportance?: number;
    classification?: MemoryClassification;
  }): MemoryEntry[] {
    return this.entries.filter((entry) => {
      if (filters.scope && entry.scope !== filters.scope) return false;
      if (filters.type && entry.type !== filters.type) return false;
      if (filters.thresholdImportance !== undefined && entry.importance < filters.thresholdImportance) return false;
      if (filters.classification && entry.classification !== filters.classification) return false;
      if (filters.tags && filters.tags.length > 0) {
        const queryTags = filters.tags.map((t) => t.toLowerCase().trim());
        const hasAll = queryTags.every((t) => entry.tags.includes(t));
        if (!hasAll) return false;
      }
      return true;
    });
  }

  /**
   * Full-text search over memory content and tags.
   */
  searchMemories(query: string): MemoryEntry[] {
    const term = query.toLowerCase().trim();
    if (!term) return [];
    return this.entries.filter(
      (entry) =>
        entry.content.toLowerCase().includes(term) ||
        entry.tags.some((tag) => tag.includes(term))
    );
  }

  /**
   * Convenience helpers for structured retrieval
   */

  getUserPreferences(): MemoryEntry[] {
    return this.getRelevantMemories({ type: "USER_PREFERENCE" });
  }

  getProjectContext(): MemoryEntry[] {
    return this.getRelevantMemories({ type: "PROJECT_CONTEXT" });
  }

  getWorkflowHistory(): MemoryEntry[] {
    return this.entries.filter((e) => e.scope === "WORKFLOW" || e.type === "WORKFLOW_PREFERENCE");
  }

  listAll(): MemoryEntry[] {
    return [...this.entries];
  }
}
