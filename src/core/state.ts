import { mkdir, access } from "node:fs/promises";
import { join } from "node:path";
import type { MissionBrief, TaskState, WorkflowPlan } from "./types.ts";
import { nowIso } from "./ids.ts";
import { DEFAULT_WORKSPACE_ROOT } from "./workspace.ts";
import { readJsonStrict, writeJsonAtomic } from "./atomicStore.ts";

export class FileStateStore {
  readonly root: string;

  constructor(root = DEFAULT_WORKSPACE_ROOT) {
    this.root = root;
  }

  taskDir(taskId: string): string {
    return join(this.root, taskId);
  }

  async ensureTaskWorkspace(taskId: string): Promise<void> {
    for (const dir of ["artifacts", "evidence", "traces", "reports", "checkpoints"]) {
      await mkdir(join(this.taskDir(taskId), dir), { recursive: true });
    }
  }

  async saveMission(mission: MissionBrief): Promise<void> {
    await this.ensureTaskWorkspace(mission.taskId);
    await writeJsonAtomic(join(this.taskDir(mission.taskId), "mission.json"), mission);
  }

  async savePlan(plan: WorkflowPlan): Promise<void> {
    await this.ensureTaskWorkspace(plan.taskId);
    await writeJsonAtomic(join(this.taskDir(plan.taskId), "plan.json"), { ...plan, updatedAt: nowIso() });
  }

  async saveState(state: TaskState): Promise<void> {
    await this.ensureTaskWorkspace(state.taskId);
    await writeJsonAtomic(join(this.taskDir(state.taskId), "state.json"), { ...state, updatedAt: nowIso() });
  }

  async loadMission(taskId: string): Promise<MissionBrief> {
    return readJsonOrThrow(join(this.taskDir(taskId), "mission.json"));
  }

  async loadPlan(taskId: string): Promise<WorkflowPlan> {
    return readJsonOrThrow(join(this.taskDir(taskId), "plan.json"));
  }

  async loadState(taskId: string): Promise<TaskState> {
    return readJsonOrThrow(join(this.taskDir(taskId), "state.json"));
  }

  async exists(taskId: string): Promise<boolean> {
    try {
      await access(join(this.taskDir(taskId), "state.json"));
      return true;
    } catch {
      return false;
    }
  }
}

async function readJsonOrThrow<T>(path: string): Promise<T> {
  const result = await readJsonStrict<T>(path);
  if (result.ok) return result.value;
  if (result.reason === "syntax") {
    throw new Error(`corrupted_json_file:${result.path}`);
  }
  const error = new Error(`missing_json_file:${result.path}`) as Error & { code: string };
  error.code = "ENOENT";
  throw error;
}

export const VALID_TRANSITIONS: Record<TaskState["status"], Set<TaskState["status"]>> = {
  created: new Set(["running", "failed"]),
  running: new Set(["completed", "failed", "blocked", "interrupted"]),
  blocked: new Set(["running", "failed"]),
  failed: new Set(["running", "created"]),
  completed: new Set([]),
  interrupted: new Set(["running", "failed"]),
};

export function validateTransition(from: TaskState["status"], to: TaskState["status"]): void {
  if (from === to) return;
  const valid = VALID_TRANSITIONS[from];
  if (!valid || !valid.has(to)) {
    throw new Error(`invalid_state_transition: Cannot transition task from status "${from}" to "${to}".`);
  }
}

export function transitionTo(state: TaskState, nextStatus: TaskState["status"]): void {
  validateTransition(state.status, nextStatus);
  state.status = nextStatus;
  state.updatedAt = nowIso();
}

export function initialState(taskId: string): TaskState {
  return {
    taskId,
    status: "created",
    currentNodeId: null,
    completedNodeIds: [],
    failedNodeIds: [],
    approvals: [],
    routeHistory: [],
    inFlight: null,
    warnings: [],
    updatedAt: nowIso()
  };
}
