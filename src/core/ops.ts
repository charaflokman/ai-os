/**
 * Phase 8 — Observability contract.
 *
 * A single derived-state module so operators (CLI, doctor, dashboards) read
 * one honest picture instead of re-inventing per-command logic:
 *
 * - Task status reuses the persisted TaskState.status; `operational` derives
 *   "executing now" vs "crashed" from the write-ahead in-flight marker
 *   (ACTIVE_TASK_GRACE_MS), and `health` collapses both to one of
 *   healthy/degraded/unknown.
 * - Workspace health aggregates tasks + orphaned records + stale temp files.
 *   corrupted/interrupted/orphaned/stale-tmp always mean DEGRADED; a scan
 *   failure means UNKNOWN; UNKNOWN is never rendered as healthy.
 * - Provider status maps healthCheck() to available/unavailable/unknown.
 * - Quota status returns the recorded source/remaining or null (unknown) —
 *   numbers are never fabricated.
 * - correlationKey(taskId, nodeId, timestamp) identifies a single trace/failure
 *   record; runId groups attempts of one execution run.
 *
 * Machine-readable output uses a versioned schema (STATUS_JSON_SCHEMA_VERSION)
 * so consumers can detect format changes explicitly.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { listTaskDirs, corruptedTaskScan, interruptedTaskScan, listOrphanedSideFiles, listStaleTmpFiles, ACTIVE_TASK_GRACE_MS } from "./workspace.ts";
import type { TaskState } from "./types.ts";
import type { ProviderAdapter, ProviderHealth } from "../providers/types.ts";

export const STATUS_JSON_SCHEMA_VERSION = 1;
export const STATUS_JSON_MAX_TASKS = 50;

export type SystemHealth = "healthy" | "degraded" | "unknown";
export type TaskOperational = "active" | "stale" | "idle";
export type ProviderOperationalStatus = "available" | "unavailable" | "unknown";

export interface DerivedTaskStatus {
  status: TaskState["status"];
  operational: TaskOperational;
  health: "healthy" | "degraded" | "unknown";
}

/** Stable correlation key for one trace/failure record (node-scoped). */
export function correlationKey(taskId: string, nodeId: string, timestamp: string): string {
  return `${taskId}:${nodeId}:${timestamp}`;
}

/**
 * Derive operational meaning from a persisted task state. Never invented:
 * "stale" requires a persisted in-flight marker older than the grace window,
 * "unknown" is only used for states with no defined health (created/pending).
 */
export function deriveTaskStatus(state: TaskState, now = Date.now()): DerivedTaskStatus {
  if (state.status === "running" && state.inFlight) {
    const fresh = now - new Date(state.inFlight.startedAt).getTime() <= ACTIVE_TASK_GRACE_MS;
    return { status: "running", operational: fresh ? "active" : "stale", health: fresh ? "healthy" : "degraded" };
  }
  switch (state.status) {
    case "completed":
      return { status: "completed", operational: "idle", health: "healthy" };
    case "failed":
    case "blocked":
    case "interrupted":
      return { status: state.status, operational: "idle", health: "degraded" };
    default:
      return { status: state.status, operational: "idle", health: "unknown" };
  }
}

/** Map a provider health check to the operational vocabulary. */
export function providerOperationalStatus(health: ProviderHealth): ProviderOperationalStatus {
  switch (health.status) {
    case "AVAILABLE":
    case "DEGRADED":
      return "available";
    case "UNAVAILABLE":
      return "unavailable";
    default:
      return "unknown";
  }
}

export interface QuotaStatusView {
  source: string;
  remainingRequests: number | null;
  remainingTokens: number | null;
}

/** Quota view for a provider account; unknown quota is null, never fabricated. */
export function quotaStatusView(account: { quota?: { source?: string; rpmRemaining?: number | null; tpmRemaining?: number | null } | null }): QuotaStatusView | null {
  const quota = account.quota;
  if (!quota || !quota.source) return null;
  return {
    source: quota.source,
    remainingRequests: typeof quota.rpmRemaining === "number" ? quota.rpmRemaining : null,
    remainingTokens: typeof quota.tpmRemaining === "number" ? quota.tpmRemaining : null,
  };
}

export interface ProviderStatusView {
  providerId: string;
  status: ProviderOperationalStatus;
  quota: QuotaStatusView | null;
}

export async function providerStatusViews(providers: ProviderAdapter[], now = Date.now()): Promise<ProviderStatusView[]> {
  const views: ProviderStatusView[] = [];
  for (const provider of providers) {
    let health: ProviderHealth;
    try {
      health = await provider.healthCheck(false);
    } catch {
      health = { status: "UNKNOWN", latencyMs: 0, checkedAt: new Date(now).toISOString() };
    }
    views.push({
      providerId: provider.providerId,
      status: providerOperationalStatus(health),
      quota: quotaStatusView(provider.getAccount()),
    });
  }
  return views;
}

export interface TaskStatusView {
  taskId: string;
  status: TaskState["status"];
  operational: TaskOperational;
  health: "healthy" | "degraded" | "unknown";
  updatedAt: string;
  warnings: number;
}

export interface WorkspaceStatusReport {
  schemaVersion: number;
  generatedAt: string;
  health: SystemHealth;
  workspace: {
    totalTasks: number;
    byStatus: Record<string, number>;
    active: number;
    interrupted: number;
    corrupted: number;
    orphanedRecords: number;
    staleTempFiles: number;
  };
  tasks: TaskStatusView[];
  providers: ProviderStatusView[];
}

/**
 * One honest status picture for a workspace: per-task derived status (bounded
 * to STATUS_JSON_MAX_TASKS, newest first), workspace-level health and provider
 * views. Corrupted/interrupted/orphaned/stale-tmp degrade the health; a scan
 * failure means UNKNOWN — never healthy.
 */
export async function statusReport(root: string, providers: ProviderAdapter[], now = Date.now()): Promise<WorkspaceStatusReport> {
  const generatedAt = new Date(now).toISOString();
  const tasks: TaskStatusView[] = [];
  const byStatus: Record<string, number> = {};
  let active = 0;
  let corruptedNames: string[] = [];
  let interruptedNames: string[] = [];
  let orphanedRecords = 0;
  let staleTempFiles = 0;
  let scanFailed = false;

  try {
    const corruptedMap = new Map<string, boolean>();
    corruptedNames = (await corruptedTaskScan(root)).map((item) => item.name);
    for (const name of corruptedNames) corruptedMap.set(name, true);
    const interrupted = await interruptedTaskScan(root, now);
    interruptedNames = interrupted.interrupted.map((item) => item.name);
    const interruptedSet = new Set(interruptedNames);
    orphanedRecords = (await listOrphanedSideFiles(root)).length;
    staleTempFiles = (await listStaleTmpFiles(root, now)).length;

    const taskNames = (await listTaskDirs(root)).map((item) => item.name);

    for (const name of taskNames) {
      if (corruptedMap.has(name)) {
        byStatus.corrupted = (byStatus.corrupted ?? 0) + 1;
        tasks.push({ taskId: name, status: "corrupted", operational: "idle", health: "degraded", updatedAt: "", warnings: 0 });
        continue;
      }
      let state: TaskState | null = null;
      try {
        const raw = JSON.parse(await readFile(join(root, name, "state.json"), "utf8")) as TaskState;
        state = typeof raw.taskId === "string" ? raw : null;
      } catch {
        state = null;
      }
      if (!state) {
        byStatus.corrupted = (byStatus.corrupted ?? 0) + 1;
        tasks.push({ taskId: name, status: "corrupted", operational: "idle", health: "degraded", updatedAt: "", warnings: 0 });
        continue;
      }
      const derived = deriveTaskStatus(state, now);
      const interruptedHit = interruptedSet.has(name);
      const finalStatus = interruptedHit ? "interrupted" : derived.status;
      const operational: TaskOperational = interruptedHit ? "stale" : derived.operational;
      if (derived.operational === "active") active += 1;
      byStatus[finalStatus] = (byStatus[finalStatus] ?? 0) + 1;
      tasks.push({
        taskId: state.taskId,
        status: finalStatus,
        operational,
        health: interruptedHit ? "degraded" : derived.health,
        updatedAt: state.updatedAt ?? "",
        warnings: state.warnings?.length ?? 0,
      });
    }
    tasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch {
    scanFailed = true;
  }

  if (scanFailed) {
    return {
      schemaVersion: STATUS_JSON_SCHEMA_VERSION,
      generatedAt,
      health: "unknown",
      workspace: { totalTasks: 0, byStatus: {}, active: 0, interrupted: 0, corrupted: 0, orphanedRecords: 0, staleTempFiles: 0 },
      tasks: [],
      providers: await providerStatusViews(providers, now),
    };
  }

  const degraded = interruptedNames.length > 0 || corruptedNames.length > 0 || orphanedRecords > 0 || staleTempFiles > 0;
  const health: SystemHealth = degraded ? "degraded" : "healthy";

  const providersView = await providerStatusViews(providers, now);
  const totalTasks = tasks.length;
  return {
    schemaVersion: STATUS_JSON_SCHEMA_VERSION,
    generatedAt,
    health,
    workspace: {
      totalTasks,
      byStatus,
      active,
      interrupted: interruptedNames.length,
      corrupted: corruptedNames.length,
      orphanedRecords,
      staleTempFiles,
    },
    tasks: tasks.slice(0, STATUS_JSON_MAX_TASKS),
    providers: providersView,
  };
}
