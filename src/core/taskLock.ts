import { mkdir, readFile, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ACTIVE_TASK_GRACE_MS } from "./workspace.ts";

/**
 * Phase 13 — cross-process single-flight task lock (window P).
 *
 * The in-memory gate in WorkflowExecutor serializes execute() within one
 * process. This file lock extends the same guarantee across processes so
 * two processes can never execute the same task concurrently and write
 * state.json last-writer-wins (each would duplicate provider calls and
 * lose the other's commits).
 *
 * Contract (honest, mirrors the crash model):
 *  - the second process FAILS FAST with TaskBusyError (code "task_busy")
 *    when the lock is fresh — a live run is never silently overridden;
 *  - a lock older than ACTIVE_TASK_GRACE_MS — the same "active task"
 *    window interruptedTaskScan uses for the write-ahead marker — is
 *    treated as the crash residue of a dead run and overridden once, with
 *    the at-least-once duplication the system already documents for a
 *    manual re-run after a crash;
 *  - a live run refreshes its lock with a heartbeat (LOCK_HEARTBEAT_MS)
 *    so a long provider call never makes its own lock look stale.
 *
 * Windows-safe: no process signalling; the lock is a single exclusive
 * create ("wx"); unlink and utimes are the only mutating calls (both
 * supported on Windows); EPERM/EACCES (antivirus/descriptor races) fail
 * closed on override and are retried once on release.
 */
export const LOCK_FILE_NAME = ".execution.lock";
export const LOCK_HEARTBEAT_MS = 60_000;
export const LOCK_OVERRIDE_RETRY_MS = 50;

export class TaskBusyError extends Error {
  readonly code = "task_busy";
  readonly taskId: string;
  readonly heldSince: Date | null;

  constructor(taskId: string, heldSince: Date | null) {
    super(
      `task_busy:${taskId}: another process holds the execution lock${heldSince ? ` (held since ${heldSince.toISOString()})` : ""}`
    );
    this.name = "TaskBusyError";
    this.taskId = taskId;
    this.heldSince = heldSince;
  }
}

export interface LockInfo {
  held: boolean;
  stale: boolean;
  ageMs: number | null;
  owner: { pid: number; taskId: string; startedAt: string } | null;
  path: string;
}

export interface LockHandle {
  readonly taskId: string;
  release(): Promise<void>;
  touch(): Promise<void>;
}

export class TaskLock {
  private readonly root: string;
  private readonly graceMs: number;

  constructor(root: string, graceMs: number = ACTIVE_TASK_GRACE_MS) {
    this.root = root;
    this.graceMs = graceMs;
  }

  lockPath(taskId: string): string {
    return join(this.root, taskId, LOCK_FILE_NAME);
  }

  /**
   * Acquire the exclusive lock for a task. Throws TaskBusyError when
   * another process holds a fresh lock. A stale lock (grace expired) is
   * overridden exactly once; a second racer that re-created the lock in
   * the window fails closed.
   */
  async acquire(taskId: string): Promise<LockHandle> {
    const path = this.lockPath(taskId);
    await mkdir(join(this.root, taskId), { recursive: true });
    const payload = JSON.stringify({ pid: process.pid, taskId, startedAt: new Date().toISOString() });
    for (let attempt = 0; ; attempt++) {
      try {
        await writeFile(path, payload, { flag: "wx" });
        break;
      } catch (error) {
        if (!isBusyFsError(error)) throw error;
        const held = await this.statLock(path);
        if (!held.held) continue; // the holder released in the race window → retry create
        if (attempt >= 1) throw new TaskBusyError(taskId, held.mtime);
        if (!held.stale) throw new TaskBusyError(taskId, held.mtime);
        try {
          await unlink(path);
        } catch (unlinkError) {
          if (isBusyFsError(unlinkError)) throw new TaskBusyError(taskId, held.mtime);
        }
      }
    }

    let released = false;
    const release = async (): Promise<void> => {
      if (released) return;
      released = true;
      try {
        await unlink(path);
      } catch (error) {
        if (isBusyFsError(error)) {
          await new Promise((resolve) => setTimeout(resolve, LOCK_OVERRIDE_RETRY_MS));
          await unlink(path).catch(() => {});
        }
      }
    };
    const touch = async (): Promise<void> => {
      const now = new Date();
      try {
        await utimes(path, now, now);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (code !== "ENOENT" && !isBusyFsError(error)) throw error;
      }
    };
    return { taskId, release, touch };
  }

  /** Diagnostic surface (doctor/tests): lock presence, staleness and owner. */
  async describe(taskId: string): Promise<LockInfo> {
    const path = this.lockPath(taskId);
    const held = await this.statLock(path);
    let owner: LockInfo["owner"] = null;
    if (held.held) {
      try {
        owner = JSON.parse(await readFile(path, "utf8")) as LockInfo["owner"];
      } catch {
        owner = null;
      }
    }
    return {
      held: held.held,
      stale: held.stale,
      ageMs: held.mtime === null ? null : Date.now() - held.mtime.getTime(),
      owner,
      path,
    };
  }

  private async statLock(path: string): Promise<{ held: boolean; stale: boolean; mtime: Date | null }> {
    try {
      const info = await stat(path);
      return { held: true, stale: Date.now() - info.mtime.getTime() > this.graceMs, mtime: info.mtime };
    } catch {
      return { held: false, stale: false, mtime: null };
    }
  }
}

function isBusyFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "EEXIST" || code === "EPERM" || code === "EACCES";
}
