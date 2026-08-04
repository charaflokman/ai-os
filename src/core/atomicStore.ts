/**
 * Phase 6 — Durable atomic file persistence.
 *
 * Every important single-file write goes through `writeJsonAtomic`: the data
 * is written to a temp file, fsync'd, then renamed over the target. A process
 * crash (or power loss) at any point leaves either the old target or the new
 * target — never a torn file. Orphaned temp files from a crash between write
 * and rename are removed by workspace cleanup (stale `.tmp` rule).
 */

import { open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

export interface JsonReadResult<T> {
  ok: true;
  value: T;
}

export interface JsonReadError {
  ok: false;
  reason: "missing" | "syntax" | "io";
  path: string;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Windows keeps a freshly-written destination briefly locked (antivirus /
 * indexing) and `rename` then fails with EPERM/EACCES. Retrying a bounded
 * number of times is safe: the temp file is exclusively ours and rename is
 * idempotent — a retry either succeeds or the previous attempt already
 * completed (in which case the final rename over our own target is a no-op).
 */
export async function renameWithRetry(tmpPath: string, path: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmpPath, path);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") throw error;
      if (attempt >= 6) throw error;
      await sleep(Math.min(50 * (attempt + 1), 400));
    }
  }
}

export async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  const tmpPath = join(dirname(path), `.${path.split(/[\\/]/u).pop()}.${Date.now().toString(36)}.${randomBytes(4).toString("hex")}.tmp`);
  const handle = await open(tmpPath, "w");
  try {
    await handle.writeFile(`${JSON.stringify(data, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await renameWithRetry(tmpPath, path);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function readJsonStrict<T>(path: string): Promise<JsonReadResult<T> | JsonReadError> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    return { ok: false, reason: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "io", path };
  }
  try {
    return { ok: true, value: JSON.parse(raw) as T };
  } catch {
    return { ok: false, reason: "syntax", path };
  }
}

/** Phase 8 — atomic write of a plain-text file (same durability as JSON writes). */
export async function writeTextAtomic(path: string, text: string): Promise<void> {
  const tmpPath = join(dirname(path), `.${path.split(/[\\/]/u).pop()}.${Date.now().toString(36)}.${randomBytes(4).toString("hex")}.tmp`);
  const handle = await open(tmpPath, "w");
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await renameWithRetry(tmpPath, path);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
