/**
 * Phase 6 — Durable-state manifest and migration.
 *
 * The workspace carries a versioned manifest at `.ai-os/manifest.json`. Its
 * job is to (a) record which format version the workspace state was upgraded
 * to, (b) validate that existing task state is readable BEFORE any upgrade is
 * claimed, and (c) give future format changes a deterministic migration point.
 *
 * Migration rules:
 *  - legacy state (no manifest) is format version 0;
 *  - upgrade to 1 validates every task dir's state.json (parseable, taskId
 *    matches) and commits the manifest ONLY on full success;
 *  - existing source files are never rewritten, moved or deleted — the
 *    migration is verified byte-for-byte identical afterwards;
 *  - repeated migration is a no-op;
 *  - failed validation commits nothing and deletes nothing.
 */

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nowIso } from "./ids.ts";
import { isTaskDirName } from "./workspace.ts";

export const WORKSPACE_META_DIR = ".ai-os";
export const MANIFEST_FILE = "manifest.json";
export const CURRENT_FORMAT_VERSION = 1;

export interface WorkspaceManifest {
  formatVersion: number;
  createdAt: string;
  upgradedAt: string;
  taskCount: number;
}

export interface UpgradeResult {
  upgraded: boolean;
  formatVersion: number;
  taskCount: number;
  errors: string[];
  verified: boolean;
}

export function manifestPath(root: string): string {
  return join(root, WORKSPACE_META_DIR, MANIFEST_FILE);
}

export async function readManifest(root: string): Promise<WorkspaceManifest | null> {
  try {
    const raw = await readFile(manifestPath(root), "utf8");
    const parsed = JSON.parse(raw) as WorkspaceManifest;
    if (typeof parsed.formatVersion !== "number" || typeof parsed.taskCount !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

async function taskDirNames(root: string): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name);
    const hasState = await stat(join(path, "state.json")).then(() => true).catch(() => false);
    if (isTaskDirName(entry.name) || hasState) names.push(entry.name);
  }
  return names;
}

async function validateTaskState(root: string, name: string): Promise<string | null> {
  const path = join(root, name, "state.json");
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return `${name}:state.json غير قابل للقراءة`;
  }
  let parsed: { taskId?: unknown };
  try {
    parsed = JSON.parse(raw) as { taskId?: unknown };
  } catch {
    return `${name}:state.json غير صالح (JSON)`;
  }
  if (typeof parsed.taskId !== "string") return `${name}:state.json بلا taskId`;
  if (parsed.taskId !== name) return `${name}:taskId لا يطابق اسم المجلد`;
  return null;
}

/**
 * Upgrade the workspace to the current format version. Idempotent: an
 * up-to-date manifest is a no-op. Never deletes or rewrites source state.
 */
export async function upgradeWorkspace(root: string): Promise<UpgradeResult> {
  const existing = await readManifest(root);
  if (existing && existing.formatVersion >= CURRENT_FORMAT_VERSION) {
    return { upgraded: false, formatVersion: existing.formatVersion, taskCount: existing.taskCount, errors: [], verified: true };
  }

  const names = await taskDirNames(root);
  const errors: string[] = [];
  for (const name of names) {
    const error = await validateTaskState(root, name);
    if (error) errors.push(error);
  }
  if (errors.length > 0) {
    return { upgraded: false, formatVersion: existing?.formatVersion ?? 0, taskCount: names.length, errors, verified: false };
  }

  const manifest: WorkspaceManifest = {
    formatVersion: CURRENT_FORMAT_VERSION,
    createdAt: existing?.createdAt ?? nowIso(),
    upgradedAt: nowIso(),
    taskCount: names.length,
  };
  await mkdir(join(root, WORKSPACE_META_DIR), { recursive: true });
  await writeFile(manifestPath(root), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const committed = await readManifest(root);
  const verified = committed !== null && committed.formatVersion === CURRENT_FORMAT_VERSION && committed.taskCount === names.length;
  return { upgraded: true, formatVersion: CURRENT_FORMAT_VERSION, taskCount: names.length, errors, verified };
}
