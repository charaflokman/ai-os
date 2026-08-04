/**
 * Phase 3.2 — Agent Orchestrator.
 *
 * Owns the workflow lifecycle (create / execute / pause / resume / cancel)
 * over a Directed Acyclic Graph (DAG) of steps. Every step is executed by an
 * injected StepRunner; the production runner is wired to the real
 * WorkflowExecutor (src/core/executor.ts) so a workflow step performs real
 * routing, quota, provider dispatch and tracing — never a simulation.
 *
 * Failure semantics (spec): a failing step is retried up to maxRetries, then
 * every dependent step is skipped, and the workflow itself is marked failed
 * with the recorded error. Cancellation skips all remaining pending steps.
 *
 * The default runner throws, so constructing an orchestrator without wiring a
 * real engine fails clearly instead of faking progress.
 */

import type { ExecutionResult, MissionBrief, WorkflowPlan } from "./types.ts";

export type WorkflowStatus = "pending" | "running" | "paused" | "completed" | "failed" | "cancelled";
export type WorkflowStepStatus = "pending" | "running" | "completed" | "failed" | "skipped" | "cancelled";
export type WorkflowStepKind = "planning" | "research" | "coding" | "testing" | "evaluation" | "writing";

export interface WorkflowStep {
  stepId: string;
  agentId: string;
  title: string;
  task: string;
  kind: WorkflowStepKind;
  dependsOn: string[];
  status: WorkflowStepStatus;
  retries: number;
  maxRetries: number;
  error: string | null;
  output: string | null;
}

export interface Workflow {
  workflowId: string;
  name: string;
  description: string;
  steps: WorkflowStep[];
  status: WorkflowStatus;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface WorkflowStepDefinition {
  stepId: string;
  agentId: string;
  title: string;
  task: string;
  kind?: WorkflowStepKind;
  dependsOn?: string[];
  maxRetries?: number;
}

export interface WorkflowDefinition {
  name: string;
  description?: string;
  steps: WorkflowStepDefinition[];
}

export interface DAGValidationResult {
  ok: boolean;
  cycle: string[];
}

export type StepRunnerResult = { ok: true; output?: string } | { ok: false; error: string };

export type StepRunner = (step: WorkflowStep, workflow: Workflow) => Promise<StepRunnerResult>;

/** Task-event sink the orchestrator notifies during execution (TaskObserver). */
export interface TaskEventSink {
  observe(taskId: string, type: string, message: string): unknown;
}

const STEP_KINDS: readonly WorkflowStepKind[] = ["planning", "research", "coding", "testing", "evaluation", "writing"];
const DEFAULT_MAX_RETRIES = 1;
const WORKFLOW_ID_LIMIT = 24;
const STEP_ID_LIMIT = 40;

function nowIso(): string {
  return new Date().toISOString();
}

function nextWorkflowId(): string {
  return `workflow_${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

function copyStep(step: WorkflowStep): WorkflowStep {
  return { ...step, dependsOn: [...step.dependsOn] };
}

function copyWorkflow(workflow: Workflow): Workflow {
  return { ...workflow, steps: workflow.steps.map(copyStep) };
}

/** Default runner: fails clearly — an orchestrator without a real engine is not usable. */
export async function defaultStepRunner(): Promise<StepRunnerResult> {
  return { ok: false, error: "no step runner configured: workflow execution requires a real executor engine" };
}

/**
 * Production runner: executes one workflow step as a single-node mission
 * through the real WorkflowExecutor. No faked results — if no provider can be
 * routed, the executor fails and the step records that error honestly.
 */
export interface StepExecutorLike {
  execute(mission: MissionBrief, plan: WorkflowPlan, options?: { evaluate?: boolean }): Promise<ExecutionResult>;
}

export function makeCoreStepRunner(executor: StepExecutorLike): StepRunner {
  return async (step, workflow) => {
    const taskId = `wf_${workflow.workflowId.slice(0, WORKFLOW_ID_LIMIT)}_${step.stepId.slice(0, STEP_ID_LIMIT)}`;
    const now = nowIso();
    const mission: MissionBrief = {
      taskId,
      objective: step.task,
      successCriteria: [],
      context: workflow.description || "",
      requiredOutput: "Provide the requested deliverable for this workflow step.",
      constraints: [],
      resources: [],
      deadline: null,
      qualityTarget: "balanced",
      riskLevel: "low",
      userApprovalPolicy: "autonomous_low_risk",
      knownUnknowns: [],
      openQuestions: [],
    };
    const plan: WorkflowPlan = {
      taskId,
      planId: `plan_${taskId}`,
      createdAt: now,
      updatedAt: now,
      nodes: [
        {
          nodeId: step.stepId,
          kind: step.kind,
          title: step.title,
          status: "pending",
          dependsOn: [],
          assignedTo: step.agentId,
          expectedTokens: 0,
          verification: [],
          requiresApproval: false,
        },
      ],
    };
    try {
      const result = await executor.execute(mission, plan, { evaluate: false });
      if (result.state.status === "completed") {
        return { ok: true, output: result.report?.finalResult ?? "" };
      }
      const failed = result.state.failedNodeIds.length > 0 ? result.state.failedNodeIds.join(", ") : result.state.status;
      return { ok: false, error: `execution ${failed}` };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
}

interface WorkflowController {
  paused: boolean;
  cancelled: boolean;
}

export class AgentOrchestrator {
  private readonly workflows = new Map<string, Workflow>();
  private readonly controllers = new Map<string, WorkflowController>();
  private readonly runner: StepRunner;
  private readonly events: TaskEventSink | null;

  constructor(runner: StepRunner = defaultStepRunner, events: TaskEventSink | null = null) {
    this.runner = runner;
    this.events = events;
  }

  private emit(taskId: string, type: string, message: string): void {
    this.events?.observe(taskId, type, message);
  }

  /** Validate that step dependencies form a DAG (no cycles). */
  validateDAG(steps: ReadonlyArray<{ stepId: string; dependsOn?: string[] }>): DAGValidationResult {
    const ids = new Set(steps.map((step) => step.stepId));
    const order: string[] = [];
    const state = new Map<string, 0 | 1 | 2>();
    for (const step of steps) state.set(step.stepId, 0);
    const visit = (id: string): boolean => {
      const mark = state.get(id) ?? 0;
      if (mark === 2) return true;
      if (mark === 1) return false;
      state.set(id, 1);
      const step = steps.find((s) => s.stepId === id);
      for (const dep of step?.dependsOn ?? []) {
        if (!ids.has(dep)) continue;
        if (!visit(dep)) return false;
      }
      state.set(id, 2);
      order.push(id);
      return true;
    };
    for (const step of steps) {
      if (state.get(step.stepId) === 0 && !visit(step.stepId)) {
        const cycle = [...state.entries()].filter(([, mark]) => mark === 1).map(([id]) => id);
        return { ok: false, cycle };
      }
    }
    return { ok: true, cycle: [] };
  }

  /** Create + store a workflow. Fail-closed: validates shape, uniqueness, DAG. */
  createWorkflow(def: WorkflowDefinition): Workflow {
    const name = typeof def.name === "string" && def.name.trim().length > 0 ? def.name.trim() : null;
    if (!name) throw new Error("AgentOrchestrator: workflow name must be a non-empty string");
    if (!Array.isArray(def.steps) || def.steps.length === 0) {
      throw new Error("AgentOrchestrator: workflow must define at least one step");
    }
    const stepIds = new Set<string>();
    for (const step of def.steps) {
      if (typeof step.stepId !== "string" || !step.stepId) {
        throw new Error("AgentOrchestrator: every workflow step must have a non-empty stepId");
      }
      if (stepIds.has(step.stepId)) {
        throw new Error(`AgentOrchestrator: duplicate stepId "${step.stepId}"`);
      }
      stepIds.add(step.stepId);
    }
    for (const step of def.steps) {
      if (typeof step.agentId !== "string" || !step.agentId) {
        throw new Error(`AgentOrchestrator: step "${step.stepId}" must have a non-empty agentId`);
      }
      if (typeof step.title !== "string" || !step.title.trim()) {
        throw new Error(`AgentOrchestrator: step "${step.stepId}" must have a non-empty title`);
      }
      if (typeof step.task !== "string" || !step.task.trim()) {
        throw new Error(`AgentOrchestrator: step "${step.stepId}" must have a non-empty task`);
      }
      if (step.kind !== undefined && !STEP_KINDS.includes(step.kind)) {
        throw new Error(`AgentOrchestrator: step "${step.stepId}" kind must be one of ${STEP_KINDS.join(", ")}`);
      }
      for (const dep of step.dependsOn ?? []) {
        if (typeof dep !== "string" || !stepIds.has(dep)) {
          throw new Error(`AgentOrchestrator: step "${step.stepId}" depends on unknown step "${String(dep)}"`);
        }
      }
      if (step.maxRetries !== undefined && (!Number.isInteger(step.maxRetries) || step.maxRetries < 0 || step.maxRetries > 5)) {
        throw new Error("AgentOrchestrator: maxRetries must be an integer between 0 and 5");
      }
    }
    const dag = this.validateDAG(def.steps);
    if (!dag.ok) {
      throw new Error(`AgentOrchestrator: workflow has a cycle: ${dag.cycle.join(" -> ")}`);
    }
    const workflowId = nextWorkflowId();
    const now = nowIso();
    const workflow: Workflow = {
      workflowId,
      name,
      description: typeof def.description === "string" ? def.description : "",
      steps: def.steps.map((step) => ({
        stepId: step.stepId,
        agentId: step.agentId,
        title: step.title.trim(),
        task: step.task.trim(),
        kind: step.kind ?? "research",
        dependsOn: [...(step.dependsOn ?? [])],
        status: "pending" as const,
        retries: 0,
        maxRetries: step.maxRetries ?? DEFAULT_MAX_RETRIES,
        error: null,
        output: null,
      })),
      status: "pending",
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      error: null,
    };
    this.workflows.set(workflowId, copyWorkflow(workflow));
    return copyWorkflow(workflow);
  }

  getWorkflow(workflowId: string): Workflow | undefined {
    const workflow = this.workflows.get(workflowId);
    return workflow ? copyWorkflow(workflow) : undefined;
  }

  listWorkflows(): Workflow[] {
    return Array.from(this.workflows.values()).map(copyWorkflow);
  }

  getActiveWorkflows(): Workflow[] {
    return this.listWorkflows().filter((workflow) => workflow.status === "running" || workflow.status === "paused");
  }

  /** Topological order (Kahn) used by executeWorkflow. */
  private topoOrder(workflow: Workflow): string[] {
    const indegree = new Map<string, number>();
    const byStep = new Map(workflow.steps.map((step) => [step.stepId, step]));
    for (const step of workflow.steps) indegree.set(step.stepId, step.dependsOn.length);
    const queue = workflow.steps.filter((step) => step.dependsOn.length === 0).map((step) => step.stepId);
    const order: string[] = [];
    while (queue.length > 0) {
      const id = queue.shift()!;
      order.push(id);
      for (const step of workflow.steps) {
        if (step.dependsOn.includes(id)) {
          indegree.set(step.stepId, (indegree.get(step.stepId) ?? 1) - 1);
          if (indegree.get(step.stepId) === 0) queue.push(step.stepId);
        }
      }
    }
    void byStep;
    return order;
  }

  /**
   * Execute a workflow. Sequential/parallel branches are resolved by the DAG
   * (dependencies first); a failed step is retried then its dependents are
   * skipped and the workflow fails. Returns the final workflow snapshot.
   */
  async executeWorkflow(workflowId: string): Promise<Workflow> {
    const workflow = this.workflows.get(workflowId);
    if (!workflow) throw new Error(`AgentOrchestrator: workflow "${workflowId}" غير موجودة.`);
    if (workflow.status === "running") throw new Error("AgentOrchestrator: task_busy workflow is already running");
    if (workflow.status === "completed" || workflow.status === "failed" || workflow.status === "cancelled") {
      throw new Error(`AgentOrchestrator: workflow "${workflowId}" is already ${workflow.status}`);
    }

    const controller = this.controllers.get(workflowId) ?? { paused: false, cancelled: false };
    this.controllers.set(workflowId, controller);
    controller.paused = false;
    controller.cancelled = false;

    workflow.status = "running";
    workflow.startedAt = workflow.startedAt ?? nowIso();
    workflow.updatedAt = nowIso();
    this.emit(workflowId, "started", `Workflow "${workflow.name}" started`);

    const order = this.topoOrder(workflow);
    let workflowFailed: string | null = null;

    for (const stepId of order) {
      if (controller.cancelled) break;
      if (controller.paused) {
        workflow.status = "paused";
        workflow.updatedAt = nowIso();
        this.emit(workflowId, "progress", "Workflow paused");
        return copyWorkflow(workflow);
      }
      const step = workflow.steps.find((s) => s.stepId === stepId)!;
      if (step.status === "completed") continue;
      if (workflowFailed !== null || step.status === "skipped" || step.status === "cancelled") continue;

      const depsFailed = step.dependsOn.some((dep) => {
        const depStep = workflow.steps.find((s) => s.stepId === dep);
        return depStep?.status === "failed" || depStep?.status === "skipped";
      });
      if (depsFailed) {
        step.status = "skipped";
        step.error = "dependency failed";
        this.emit(workflowId, "progress", `Step "${step.title}" skipped (dependency failed)`);
        continue;
      }

      step.status = "running";
      step.retries = 0;
      step.error = null;
      workflow.updatedAt = nowIso();
      this.emit(workflowId, "progress", `Step "${step.title}" running`);

      let outcome: StepRunnerResult = { ok: false, error: "no outcome" };
      while (step.retries <= step.maxRetries) {
        outcome = await this.runner(step, workflow);
        if (outcome.ok) break;
        if (step.retries < step.maxRetries) {
          step.retries += 1;
          this.emit(workflowId, "retry", `Step "${step.title}" retrying (attempt ${step.retries})`);
        } else {
          break;
        }
      }

      if (outcome.ok) {
        step.status = "completed";
        step.output = outcome.output ?? "";
        this.emit(workflowId, "progress", `Step "${step.title}" completed`);
      } else {
        step.status = "failed";
        step.error = outcome.error;
        workflowFailed = outcome.error;
        this.emit(workflowId, "failed", `Step "${step.title}" failed: ${outcome.error}`);
        break;
      }
    }

    if (controller.cancelled) {
      for (const step of workflow.steps) {
        if (step.status === "pending" || step.status === "running") {
          step.status = "cancelled";
          step.error = "workflow cancelled";
        }
      }
      workflow.status = "cancelled";
      workflow.error = "cancelled by user";
      workflow.finishedAt = nowIso();
      this.emit(workflowId, "failed", "Workflow cancelled");
    } else if (workflowFailed !== null) {
      for (const step of workflow.steps) {
        if (step.status === "pending" || step.status === "skipped") step.status = "skipped";
      }
      workflow.status = "failed";
      workflow.error = workflowFailed;
      workflow.finishedAt = nowIso();
      this.emit(workflowId, "failed", `Workflow failed: ${workflowFailed}`);
    } else if (workflow.status !== "paused") {
      workflow.status = "completed";
      workflow.finishedAt = nowIso();
      this.emit(workflowId, "completed", `Workflow "${workflow.name}" completed`);
    }
    workflow.updatedAt = nowIso();
    return copyWorkflow(workflow);
  }

  /** Pause at the next step boundary (or immediately when idle). */
  async pauseWorkflow(workflowId: string): Promise<Workflow> {
    const workflow = this.workflows.get(workflowId);
    if (!workflow) throw new Error(`AgentOrchestrator: workflow "${workflowId}" غير موجودة.`);
    const controller = this.controllers.get(workflowId) ?? { paused: false, cancelled: false };
    this.controllers.set(workflowId, controller);
    if (workflow.status === "running") {
      controller.paused = true;
      workflow.status = "paused";
      workflow.updatedAt = nowIso();
      this.emit(workflowId, "progress", "Workflow paused");
      return copyWorkflow(workflow);
    }
    if (workflow.status === "pending") {
      workflow.status = "paused";
      workflow.updatedAt = nowIso();
      return copyWorkflow(workflow);
    }
    return copyWorkflow(workflow);
  }

  /** Resume a paused workflow. */
  async resumeWorkflow(workflowId: string): Promise<Workflow> {
    const workflow = this.workflows.get(workflowId);
    if (!workflow) throw new Error(`AgentOrchestrator: workflow "${workflowId}" غير موجودة.`);
    if (workflow.status !== "paused") return copyWorkflow(workflow);
    return this.executeWorkflow(workflowId);
  }

  /** Cancel a running or pending workflow; remaining steps are cancelled. */
  async cancelWorkflow(workflowId: string): Promise<Workflow> {
    const workflow = this.workflows.get(workflowId);
    if (!workflow) throw new Error(`AgentOrchestrator: workflow "${workflowId}" غير موجودة.`);
    const controller = this.controllers.get(workflowId) ?? { paused: false, cancelled: false };
    controller.cancelled = true;
    this.controllers.set(workflowId, controller);
    if (workflow.status === "pending" || workflow.status === "paused") {
      for (const step of workflow.steps) {
        if (step.status === "pending") {
          step.status = "cancelled";
          step.error = "workflow cancelled";
        }
      }
      workflow.status = "cancelled";
      workflow.error = "cancelled by user";
      workflow.finishedAt = nowIso();
      workflow.updatedAt = nowIso();
      this.emit(workflowId, "failed", "Workflow cancelled");
    }
    return copyWorkflow(workflow);
  }
}
