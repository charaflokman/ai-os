/**
 * Phase R — Workspace hygiene.
 *
 * The default workspace root is a single shared constant, and this module
 * provides deterministic helpers to inspect and clean task directories.
 * Cleanup only ever touches directories that look like task dirs (intake
 * `task_*` naming or containing a `state.json`); everything else is left
 * alone.
 *
 * Phase 6 — durability safety. Tasks with a fresh write-ahead in-flight marker
 * are treated as ACTIVE and are never removed (not even with `--all`), because
 * another process may be executing them right now. Orphaned atomic-store temp
 * files (`.tmp`) older than an hour are removed by clean. `interruptedTaskScan`
 * identifies crashed tasks (stuck `running`) for doctor/status reporting.
 */

import { readdir, readFile, rm, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

export const DEFAULT_WORKSPACE_ROOT = "workspace";
export const DEFAULT_STALE_AFTER_MS = 24 * 60 * 60 * 1000;
/** A task whose in-flight marker is fresher than this is considered active. */
export const ACTIVE_TASK_GRACE_MS = 10 * 60 * 1000;
/** Atomic-store temp files older than this are orphans from crashed writes. */
export const ORPHAN_TMP_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * Phase 8 — per-task side stores live at the workspace root, keyed by taskId.
 * A side-store file whose owning task dir no longer exists is an orphaned
 * record: it is removed by `clean` (never for tasks that still exist) and
 * reported by doctor.
 */
export const SIDE_STORE_SUFFIXES = [".audit.jsonl", ".memory.json", ".failures.json"] as const;

export interface TaskDirInfo {
  name: string;
  lastModifiedMs: number;
}

export interface WorkspaceStats {
  totalDirs: number;
  taskDirs: number;
  files: number;
  bytes: number;
  oldestTaskMs: number | null;
  newestTaskMs: number | null;
}

export interface InterruptedTaskInfo {
  name: string;
  taskId: string;
  currentNodeId: string | null;
  inFlight: { nodeId: string; startedAt: string; attempt: number } | null;
  updatedAt: string;
}

export function isTaskDirName(name: string): boolean {
  return name.startsWith("task_");
}

async function isTaskDir(path: string): Promise<boolean> {
  try {
    await stat(join(path, "state.json"));
    return true;
  } catch {
    return false;
  }
}

export async function listTaskDirs(root: string): Promise<TaskDirInfo[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const info: TaskDirInfo[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name);
    const hasStateFile = await isTaskDir(path);
    if (!isTaskDirName(entry.name) && !hasStateFile) continue;
    try {
      const meta = await stat(path);
      info.push({ name: entry.name, lastModifiedMs: meta.mtimeMs });
    } catch {
      // Directory vanished mid-scan; skip it.
    }
  }
  return info.sort((a, b) => a.lastModifiedMs - b.lastModifiedMs);
}

interface TaskActivity {
  active: boolean;
  inFlight: { nodeId: string; startedAt: string; attempt: number } | null;
}

/**
 * Read a task dir's persisted state to determine whether a task is currently
 * executing (fresh write-ahead in-flight marker). A crashed task's stale
 * marker must NOT protect it forever — staleness is judged against
 * ACTIVE_TASK_GRACE_MS.
 */
export async function taskActivity(root: string, name: string, now = Date.now()): Promise<TaskActivity> {
  const path = join(root, name, "state.json");
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as {
      status?: string;
      inFlight?: { nodeId: string; startedAt: string; attempt: number } | null;
    };
    if (raw.status !== "running" || !raw.inFlight) return { active: false, inFlight: null };
    const started = new Date(raw.inFlight.startedAt).getTime();
    return { active: now - started <= ACTIVE_TASK_GRACE_MS, inFlight: raw.inFlight };
  } catch {
    return { active: false, inFlight: null };
  }
}

/**
 * Phase 6 — scan for tasks that look interrupted: status "running" with no
 * fresh in-flight marker (crashed mid-run) OR a fresh marker (executing now).
 */
export async function interruptedTaskScan(root: string, now = Date.now()): Promise<{ interrupted: InterruptedTaskInfo[]; active: InterruptedTaskInfo[] }> {
  const interrupted: InterruptedTaskInfo[] = [];
  const active: InterruptedTaskInfo[] = [];
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name);
    if (!(await isTaskDir(path))) continue;
    let parsed: {
      status?: string;
      taskId?: string;
      currentNodeId?: string | null;
      inFlight?: { nodeId: string; startedAt: string; attempt: number } | null;
      updatedAt?: string;
    } | null = null;
    try {
      parsed = JSON.parse(await readFile(join(path, "state.json"), "utf8")) as typeof parsed;
    } catch {
      continue;
    }
    if (parsed.status !== "running") continue;
    const info: InterruptedTaskInfo = {
      name: entry.name,
      taskId: parsed.taskId ?? entry.name,
      currentNodeId: parsed.currentNodeId ?? null,
      inFlight: parsed.inFlight ?? null,
      updatedAt: parsed.updatedAt ?? "",
    };
    if (parsed.inFlight && now - new Date(parsed.inFlight.startedAt).getTime() <= ACTIVE_TASK_GRACE_MS) {
      active.push(info);
    } else {
      interrupted.push(info);
    }
  }
  return { interrupted, active };
}

/**
 * Phase 8 — D1: task dirs whose persisted state.json is not parseable JSON.
 * `interruptedTaskScan` deliberately skips unparseable states; a corrupted
 * state is an operator-decision condition of its own (the task cannot resume
 * and its durability records are stranded), so it is surfaced explicitly by
 * doctor and status.
 */
export async function corruptedTaskScan(root: string): Promise<{ name: string }[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const corrupted: { name: string }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name);
    if (!(await isTaskDir(path))) continue;
    try {
      JSON.parse(await readFile(join(path, "state.json"), "utf8"));
    } catch {
      corrupted.push({ name: entry.name });
    }
  }
  return corrupted.sort((a, b) => a.name.localeCompare(b.name));
}

export async function workspaceStats(root: string): Promise<WorkspaceStats> {
  const taskDirs = await listTaskDirs(root);
  const files = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  let bytes = 0;
  for (const entry of files) {
    if (!entry.isDirectory()) {
      try {
        bytes += (await stat(join(entry.parentPath, entry.name))).size;
      } catch {
        // Ignore vanishing files.
      }
    }
  }
  return {
    totalDirs: taskDirs.length,
    taskDirs: taskDirs.length,
    files: files.filter((entry) => !entry.isDirectory()).length,
    bytes,
    oldestTaskMs: taskDirs.length > 0 ? taskDirs[0].lastModifiedMs : null,
    newestTaskMs: taskDirs.length > 0 ? taskDirs[taskDirs.length - 1].lastModifiedMs : null,
  };
}

export interface CleanResult {
  removed: string[];
  retained: number;
  activeRetained: string[];
  removedStaleTmp: string[];
  removedOrphanSideFiles: string[];
  dryRun: boolean;
}

/**
 * Phase 8 — side-store files (`<taskId>.audit.jsonl`, `<taskId>.memory.json`,
 * `<taskId>.failures.json`) at the workspace root that have no owning task
 * dir. They are orphaned records: safe to remove because their task is gone,
 * but they are reported and cleaned explicitly — never silently.
 */
export async function listOrphanedSideFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const orphans: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const suffix = SIDE_STORE_SUFFIXES.find((item) => entry.name.endsWith(item));
    if (!suffix) continue;
    const taskId = entry.name.slice(0, -suffix.length);
    if (taskId.length === 0) continue;
    try {
      await stat(join(root, taskId));
    } catch {
      orphans.push(entry.name);
    }
  }
  return orphans.sort();
}

/** Atomic-store `.tmp` files older than the orphan window (crashed writes). */
export async function listStaleTmpFiles(root: string, now = Date.now()): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const stale: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".tmp")) continue;
    try {
      const meta = await stat(join(root, entry.name));
      if (now - meta.mtimeMs > ORPHAN_TMP_MAX_AGE_MS) stale.push(entry.name);
    } catch {
      // Vanished mid-scan; skip.
    }
  }
  return stale.sort();
}

/**
 * Remove stale task directories. Never touches non-task dirs. When `dryRun`
 * is set nothing is deleted and the would-be removals are returned. Tasks
 * with a fresh in-flight marker (executing in another process) are always
 * retained, even with `--all`. Stale `.tmp` files at the workspace root are
 * removed as orphaned atomic-store temp files.
 *
 * Phase 8 — orphaned side-store records (`<taskId>.audit.jsonl`,
 * `<taskId>.memory.json`, `<taskId>.failures.json`) whose task dir no longer
 * exists are removed together with stale tasks. A side-store file whose task
 * dir still exists is NEVER removed — durable records of live tasks are
 * never deleted accidentally.
 */
export async function cleanStaleTasks(
  root: string,
  options: { olderThanMs?: number; all?: boolean; dryRun?: boolean } = {}
): Promise<CleanResult> {
  const olderThanMs = options.olderThanMs ?? DEFAULT_STALE_AFTER_MS;
  const dryRun = options.dryRun === true;
  const now = Date.now();
  const taskDirs = await listTaskDirs(root);
  const removed: string[] = [];
  const activeRetained: string[] = [];
  let retained = 0;
  for (const taskDir of taskDirs) {
    const { active } = await taskActivity(root, taskDir.name, now);
    if (active) {
      activeRetained.push(taskDir.name);
      retained += 1;
      continue;
    }
    const stale = options.all === true || now - taskDir.lastModifiedMs >= olderThanMs;
    if (!stale) {
      retained += 1;
      continue;
    }
    removed.push(taskDir.name);
    if (!dryRun) {
      await rm(join(root, taskDir.name), { recursive: true, force: true });
    }
  }

  const removedStaleTmp: string[] = [];
  const staleTmp = await listStaleTmpFiles(root, now);
  for (const name of staleTmp) {
    removedStaleTmp.push(name);
    if (!dryRun) await unlink(join(root, name));
  }

  // Phase 8 — orphaned side-store records (their owning task dir is gone,
  // either removed above or missing already). Never touches files whose task
  // dir still exists, and never anything that is not a known side-store.
  const removedOrphanSideFiles: string[] = [];
  const orphans = await listOrphanedSideFiles(root);
  for (const name of orphans) {
    removedOrphanSideFiles.push(name);
    if (!dryRun) await unlink(join(root, name));
  }

  return { removed, retained, activeRetained, removedStaleTmp, removedOrphanSideFiles, dryRun };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
