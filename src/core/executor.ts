import type { ExecutionOptions, ExecutionResult, MissionBrief, RouteDecision, RunTrace, TaskState, WorkflowPlan } from "./types.ts";
import { nowIso } from "./ids.ts";
import { TaskDifficultyAgent } from "./difficulty.ts";
import { ModelRouter } from "./router.ts";
import { validateWorkflowPlan } from "./planner.ts";
import { ApprovalGate } from "./approval.ts";
import { ExecutableAgentRegistry, AgentInput } from "./agent.ts";
import { FileStateStore, initialState, transitionTo } from "./state.ts";
import { LocalTraceStore, redactSecrets } from "./tracing.ts";
import { ResultsReporter } from "./reporting.ts";
import { consumeQuota } from "./quota.ts";
import { AccountRegistry } from "./accountRegistry.ts";
import { QuotaManager } from "./quotaManager.ts";
import type { ProviderAdapter, ProviderExecutionResult, Usage } from "../providers/types.ts";
import type { AccountResource, WorkflowNode } from "./types.ts";
import { ContextAssembler, budgetForModel } from "./contextAssembler.ts";
import type { ContextSection } from "./contextAssembler.ts";
import { createSafeToolRegistry, formatToolResult } from "./tools.ts";
import type { ToolDefinition, ToolMessage } from "./tools.ts";
import { extractJsonObject, validateJsonAgainstSchema } from "./schema.ts";
import { backoffDelayMs, isRetryableErrorClass, sleep } from "./retry.ts";
import type { CompletionRequest } from "../providers/types.ts";
import { evaluateNode } from "./evaluator.ts";
import { FailureLedger, recoveryBudget } from "./failureRecord.ts";
import type { FailurePhase } from "./failureRecord.ts";
import { allocateDeferredBudget, dispatchLabel } from "./dispatch.ts";
import type { DeferredBudget } from "./dispatch.ts";
import { AuditTrail } from "./audit.ts";
import type { AuditLevel } from "./audit.ts";
import { SessionMemory } from "./sessionMemory.ts";
import { TaskLock, LOCK_HEARTBEAT_MS } from "./taskLock.ts";

const DEFAULT_CONTEXT_WINDOW = 128_000;
const MAX_TOOL_ITERATIONS = 4;
const MAX_PRIOR_OUTPUT_CHARS = 500;

export class WorkflowExecutor {
  private readonly difficultyAgent = new TaskDifficultyAgent();
  private readonly approvalGate = new ApprovalGate();
  private readonly reporter = new ResultsReporter();
  private readonly assembler = new ContextAssembler();
  private readonly executableAgents = new ExecutableAgentRegistry();

  private readonly providers: ProviderAdapter[];
  private readonly router: ModelRouter;
  private readonly stateStore: FileStateStore;
  private readonly traceStore: LocalTraceStore;
  private readonly accountRegistry?: AccountRegistry;
  private readonly quotaManager?: QuotaManager;
  private readonly failureLedger?: FailureLedger;
  private readonly auditTrail?: AuditTrail;
  private readonly sessionMemory?: SessionMemory;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly taskLock: TaskLock;

  constructor(
    providers: ProviderAdapter[],
    router: ModelRouter,
    stateStore: FileStateStore,
    traceStore: LocalTraceStore,
    accountRegistry?: AccountRegistry,
    quotaManager?: QuotaManager,
    failureLedger?: FailureLedger,
    audit?: AuditTrail,
    sessionMemory?: SessionMemory
  ) {
    this.providers = providers;
    this.router = router;
    this.stateStore = stateStore;
    this.traceStore = traceStore;
    this.accountRegistry = accountRegistry;
    this.quotaManager = quotaManager;
    this.failureLedger = failureLedger;
    this.auditTrail = audit;
    this.sessionMemory = sessionMemory;
    // Phase 13 — the file lock lives on the same workspace as the state it
    // protects, so any two processes sharing a root serialize on it.
    this.taskLock = new TaskLock(stateStore.root);
  }

  /** Phase 5 — diagnostic surface for doctor/CLI: which reliability components are wired. */
  get reliabilitySummary(): { audit: boolean; sessionMemory: boolean; failureLedger: boolean } {
    return {
      audit: this.auditTrail !== undefined,
      sessionMemory: this.sessionMemory !== undefined,
      failureLedger: this.failureLedger !== undefined,
    };
  }

  private async audit(level: AuditLevel, event: string, data: Record<string, unknown>, taskId: string, nodeId: string | null): Promise<void> {
    if (!this.auditTrail) return;
    await this.auditTrail.append({ level, event, taskId, nodeId, data });
  }

  async execute(mission: MissionBrief, plan: WorkflowPlan, options: ExecutionOptions = {}): Promise<ExecutionResult> {
    const prior = this.locks.get(mission.taskId) ?? Promise.resolve();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    this.locks.set(mission.taskId, gate);
    await prior;
    try {
      // Phase 13 — cross-process single-flight: the file lock extends the
      // in-memory gate across processes. A second process executing the same
      // task fails fast (task_busy) instead of clobbering state.json. The
      // heartbeat refreshes the lock during long runs so it never goes stale
      // while this process is alive; the finally releases it on every path.
      const lock = await this.taskLock.acquire(mission.taskId);
      const heartbeat = setInterval(() => { void lock.touch().catch(() => {}); }, LOCK_HEARTBEAT_MS);
      heartbeat.unref?.();
      try {
        return await this.runOnce(mission, plan, options);
      } finally {
        clearInterval(heartbeat);
        await lock.release();
      }
    } finally {
      release();
      if (this.locks.get(mission.taskId) === gate) this.locks.delete(mission.taskId);
    }
  }

  private async runOnce(mission: MissionBrief, plan: WorkflowPlan, options: ExecutionOptions = {}): Promise<ExecutionResult> {
    // Validate the workflow DAG plan before execution
    validateWorkflowPlan(plan);

    // Phase 8 — one execution run of a task carries one runId, shared by every
    // trace and failure record of this run (correlation with the audit
    // lifecycle is via (taskId, nodeId, timestamp)).
    const runId = `run_${mission.taskId}_${Date.now().toString(36)}`;
    await this.stateStore.saveMission(mission);
    await this.stateStore.savePlan(plan);

    let state = await this.stateStore.exists(mission.taskId)
      ? await this.stateStore.loadState(mission.taskId)
      : initialState(mission.taskId);
    transitionTo(state, "running");
    if (!state.warnings) state.warnings = [];
    state.inFlight = state.inFlight ?? null;
    await this.effect("audit", mission.taskId, null, state, () => this.audit("info", "mission_started", { objective: mission.objective, nodeCount: plan.nodes.length, riskLevel: mission.riskLevel }, mission.taskId, null));

    if (plan.nodes.length === 0) {
      transitionTo(state, "failed");
      state.currentNodeId = null;
      state.inFlight = null;
      await this.stateStore.saveState(state);
      const warningsBefore = state.warnings.length;
      await this.effect("audit", mission.taskId, null, state, () => this.audit("error", "task_finished", { status: state.status }, mission.taskId, null));
      await this.flushWarnings(state, warningsBefore);
      return { state, interrupted: false };
    }

    let completedThisRun = 0;
    const outputs = new Map<string, string>();
    let deferred: DeferredBudget | null = null;
    for (const current of plan.nodes) {
      if (state.completedNodeIds.includes(current.nodeId)) continue;
      if (!current.dependsOn.every((dep) => state.completedNodeIds.includes(dep))) continue;

      if (options.deferredBudget === true && !deferred) {
        const difficulty = this.difficultyAgent.assess(mission);
        deferred = allocateDeferredBudget(plan, mission, difficulty.expectedInputTokens);
      }
      const deferredOutputTokens = deferred?.allocations.find((a) => a.nodeId === current.nodeId)?.budgetTokens;

      // Phase 6 — write-ahead intent: persisted BEFORE any provider call so a
      // crash leaves an identifiable record of possibly-started work. Never
      // auto-resumed; recovery is a deliberate, user-visible decision.
      state.currentNodeId = current.nodeId;
      state.inFlight = { nodeId: current.nodeId, startedAt: nowIso(), attempt: 0 };
      await this.stateStore.saveState(state);
      await this.effect("audit", mission.taskId, current.nodeId, state, () => this.audit("info", "node_started", { kind: current.kind, label: dispatchLabel(current) }, mission.taskId, current.nodeId));

      if (this.approvalGate.requiresApproval(current, mission.riskLevel)) {
        const approved = options.approvals?.[current.nodeId] === true;
        const request = { ...this.approvalGate.createRequest(mission.taskId, current, mission.riskLevel), approved };
        state.approvals.push(request);
        if (!approved) {
          transitionTo(state, "blocked");
          state.inFlight = null;
          // Phase 12 — commit the blocked state BEFORE any side store write:
          // the state file is the sole authoritative commit point on every
          // terminal path, so a crash can never leave audit/trace ahead of it.
          await this.stateStore.saveState(state);
          await this.effect("trace", mission.taskId, current.nodeId, state, () => this.traceStore.record(trace(mission.taskId, current.nodeId, current.assignedTo, null, 0, 0, 0, "blocked", ["approval_required"], 0, undefined, { runId })));
          const warningsBefore = state.warnings.length;
          await this.effect("audit", mission.taskId, current.nodeId, state, () => this.audit("warn", "approval_blocked", { reasons: request.reason }, mission.taskId, current.nodeId));
          await this.effect("audit", mission.taskId, null, state, () => this.audit("warn", "task_finished", { status: state.status }, mission.taskId, null));
          await this.flushWarnings(state, warningsBefore);
          return { state, interrupted: false };
        }
      }

      const difficulty = this.difficultyAgent.assess(mission);
      const resourcePlan = this.router.buildResourcePlan(mission, difficulty);
      const route = resourcePlan.selected ?? resourcePlan.legalCandidates[0] ?? null;
      if (!route) {
        transitionTo(state, "failed");
        state.failedNodeIds.push(current.nodeId);
        state.inFlight = null;
        current.error = resourcePlan.blockedReasons.join("; ") || "no_route";
        // Phase 12 — commit the failed state BEFORE any side store write: the
        // state file is the sole authoritative commit point on every terminal
        // path, so a crash can never leave audit/trace/memory/failure ahead of it.
        await this.stateStore.saveState(state);
        const warningsBefore = state.warnings.length;
        await this.effect("failure", mission.taskId, current.nodeId, state, () => this.recordFailure(mission, current.nodeId, "dispatch", "no_route", current.error, null, 0, runId));
        await this.effect("trace", mission.taskId, current.nodeId, state, () => this.traceStore.record(trace(mission.taskId, current.nodeId, current.assignedTo, null, 0, 0, 0, "failure", [current.error], 0, undefined, { runId })));
        await this.effect("audit", mission.taskId, current.nodeId, state, () => this.audit("error", "dispatch_failed", { code: "no_route", message: current.error }, mission.taskId, current.nodeId));
        await this.effect("audit", mission.taskId, null, state, () => this.audit("error", "task_finished", { status: state.status }, mission.taskId, null));
        await this.effect("memory", mission.taskId, current.nodeId, state, () => this.sessionMemory?.record(mission.taskId, current.nodeId, `فشلت العقدة ${current.nodeId}: ${current.error}`));
        await this.flushWarnings(state, warningsBefore);
        return { state, interrupted: false };
      }

      let recoveryRuns = 0;
      try {
        let completion;
        const agent = this.executableAgents.get(current.assignedTo);
        if (agent) {
          const agentInput: AgentInput = {
            missionId: mission.taskId,
            taskId: mission.taskId,
            nodeId: current.nodeId,
            objective: current.title,
            context: redactSecrets(mission.context),
            dependencies: Object.fromEntries(
              Array.from(outputs.entries()).map(([k, v]) => [k, redactSecrets(v)])
            ),
            constraints: mission.constraints.map((c) => redactSecrets(c)),
            requiredCapabilities: current.verification,
          };
          const agentResult = await agent.execute(agentInput, async (promptText) => {
            const stepCompletion = await this.runWithFallback(
              route,
              difficulty,
              { ...mission, objective: redactSecrets(promptText) },
              current,
              options,
              outputs,
              deferredOutputTokens
            );
            return redactSecrets(stepCompletion.content);
          });
          if (!agentResult.success) {
            throw new Error(agentResult.errors.map((e) => redactSecrets(e)).join("; ") || "agent_execution_failed");
          }
          // Adapt AgentResult to the expected completion structure
          completion = {
            route,
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp: nowIso(), source: "ESTIMATED" as const },
            latencyMs: 0,
            retries: 0,
            errors: agentResult.errors.map((e) => redactSecrets(e)),
            toolsUsed: [] as string[],
            content: redactSecrets(agentResult.output),
            fallbackUsed: false,
          };
        } else {
          completion = await this.runWithFallback(
            route,
            difficulty,
            mission,
            current,
            options,
            outputs,
            deferredOutputTokens
          );
        }
        if (options.evaluate === true && (options.recoveryAttempts ?? 0) > 0) {
          for (let attempt = 0; attempt <= (options.recoveryAttempts ?? 0); attempt += 1) {
            const evaluation = evaluateNode(current, completion.content, mission, nowIso());
            await this.effect("audit", mission.taskId, current.nodeId, state, () => this.audit("info", "node_evaluated", { verdict: evaluation.verdict, score: evaluation.score, reasons: evaluation.reasons }, mission.taskId, current.nodeId));
            if (evaluation.verdict !== "FAIL") break;
            if (attempt < (options.recoveryAttempts ?? 0)) {
              await this.effect("failure", mission.taskId, current.nodeId, state, () => this.recordFailure(mission, current.nodeId, "recovery", `evaluation_failed:${evaluation.reasons.join(",")}`, evaluation.reasons.join("; "), completion.route, attempt + 1, runId));
              await this.effect("audit", mission.taskId, current.nodeId, state, () => this.audit("warn", "recovery_attempted", { attempt: attempt + 1, reasons: evaluation.reasons }, mission.taskId, current.nodeId));
              await this.effect("memory", mission.taskId, current.nodeId, state, () => this.sessionMemory?.record(mission.taskId, current.nodeId, `إعادة محاولة ${attempt + 1} للعقدة ${current.nodeId}: ${evaluation.reasons.join("; ")}`));
              const escalated: WorkflowNode = { ...current, expectedTokens: recoveryBudget(current.expectedTokens, attempt + 1) };
              completion = await this.runWithFallback(route, difficulty, mission, escalated, options, outputs, deferredOutputTokens);
              recoveryRuns += 1;
              continue;
            }
            await this.effect("failure", mission.taskId, current.nodeId, state, () => this.recordFailure(mission, current.nodeId, "evaluation", `evaluation_failed:${evaluation.reasons.join(",")}`, evaluation.reasons.join("; "), completion.route, attempt + 1, runId));
            throw new Error(`evaluation_failed:${evaluation.reasons.join("; ")}`);
          }
        }
        state.routeHistory.push(completion.route);
        state.completedNodeIds.push(current.nodeId);
        outputs.set(current.nodeId, completion.content);
        state.inFlight = null;
        // Phase 7 — commit the node completion BEFORE side effects. The state
        // file is the authoritative commit point: a crash can therefore never
        // leave side stores ahead of it, and a manual re-run never re-executes
        // a node whose completion is already committed (no duplicate external
        // work beyond the unavoidable provider-success/crash window). Side
        // stores still can never block the outcome; if an effect failure
        // pushed warnings after the commit, save again so they stay durable.
        const warningsBeforeEffects = state.warnings.length;
        await this.stateStore.saveState(state);
        await this.effect("trace", mission.taskId, current.nodeId, state, () => this.traceStore.record(trace(mission.taskId, current.nodeId, current.assignedTo, completion.route.modelId, completion.usage.inputTokens, completion.usage.outputTokens, completion.latencyMs, "success", completion.errors, completion.retries, completion.toolsUsed, { runId, providerId: completion.route.providerId, accountResourceId: completion.route.accountResourceId, fallbackUsed: completion.fallbackUsed, recoveryAttempts: recoveryRuns, quota: this.quotaSnapshot(completion.route.providerId) })));
        await this.effect("memory", mission.taskId, current.nodeId, state, () => this.sessionMemory?.record(mission.taskId, current.nodeId, `اكتملت العقدة ${current.nodeId} (${current.kind}) عبر ${completion.route.modelId} مع ${completion.retries} محاولات إعادة.`));
        await this.effect("audit", mission.taskId, current.nodeId, state, () => this.audit("info", "node_completed", { modelId: completion.route.modelId, inputTokens: completion.usage.inputTokens, outputTokens: completion.usage.outputTokens, retries: completion.retries }, mission.taskId, current.nodeId));
        await this.flushWarnings(state, warningsBeforeEffects);
        completedThisRun += 1;
      } catch (err) {
        transitionTo(state, "failed");
        state.failedNodeIds.push(current.nodeId);
        state.inFlight = null;
        current.error = redactSecrets(err instanceof Error ? err.message : String(err));
        // Phase 12 — commit the failed state BEFORE any side store write: the
        // state file is the sole authoritative commit point on every terminal
        // path, so a crash can never leave audit/trace/memory/failure ahead of it.
        await this.stateStore.saveState(state);
        const warningsBeforeCatch = state.warnings.length;
        if (!(err instanceof Error && err.message.startsWith("evaluation_failed"))) {
          await this.effect("failure", mission.taskId, current.nodeId, state, () => this.recordFailure(mission, current.nodeId, "execution", "execution_failed", current.error, route, 0, runId));
        }
        await this.effect("trace", mission.taskId, current.nodeId, state, () => this.traceStore.record(trace(mission.taskId, current.nodeId, current.assignedTo, route.modelId, 0, 0, 0, "failure", [current.error], 0, undefined, { runId, providerId: route.providerId, accountResourceId: route.accountResourceId, recoveryAttempts: recoveryRuns })));
        await this.effect("memory", mission.taskId, current.nodeId, state, () => this.sessionMemory?.record(mission.taskId, current.nodeId, `فشلت العقدة ${current.nodeId}: ${current.error}`));
        await this.effect("audit", mission.taskId, current.nodeId, state, () => this.audit("error", "node_failed", { code: "execution_failed", message: current.error }, mission.taskId, current.nodeId));
        await this.effect("audit", mission.taskId, null, state, () => this.audit("error", "task_finished", { status: state.status }, mission.taskId, null));
        await this.flushWarnings(state, warningsBeforeCatch);
        return { state, interrupted: false };
      }

      if (options.interruptAfterCompletedNodes && completedThisRun >= options.interruptAfterCompletedNodes) {
        transitionTo(state, "interrupted");
        state.currentNodeId = current.nodeId;
        state.inFlight = null;
        await this.stateStore.saveState(state);
        const warningsBefore = state.warnings.length;
        await this.effect("audit", mission.taskId, null, state, () => this.audit("warn", "task_interrupted", { completedNodes: completedThisRun }, mission.taskId, null));
        await this.flushWarnings(state, warningsBefore);
        return { state, interrupted: true };
      }
    }

    transitionTo(state, "completed");
    state.currentNodeId = null;
    state.inFlight = null;
    await this.stateStore.saveState(state);
    const warningsBefore = state.warnings.length;
    await this.effect("audit", mission.taskId, null, state, () => this.audit("info", "task_completed", { status: state.status, completedNodes: state.completedNodeIds.length }, mission.taskId, null));
    await this.flushWarnings(state, warningsBefore);
    return {
      state,
      report: this.reporter.createReport(state, plan, mission.objective),
      interrupted: false
    };
  }

  /**
   * Phase 6 — run a storage effect without ever blocking the task outcome
   * commit. Failures are recorded durably on the task state as warnings and
   * surface through `status`/doctor; the state file remains the authoritative
   * commit point.
   */
  private async effect(label: string, taskId: string, nodeId: string | null, state: TaskState, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (error) {
      // Phase 8 — warnings are redacted at write time, so secrets can never
      // reach the persisted task state even though warnings were only ever
      // redacted on display before.
      const detail = redactSecrets(error instanceof Error ? error.message : String(error));
      state.warnings.push(`${label}:${detail}`);
      try {
        await this.audit("error", "storage_effect_failed", { label, message: detail, taskId, nodeId }, taskId, nodeId);
      } catch {
        // The audit chain itself may be the failing store; the warning above
        // is already durably recorded on the task state.
      }
    }
  }

  /**
   * Phase 7 — persist warnings that effects pushed AFTER a state commit, so
   * the durable-warning contract holds even when the commit runs first.
   */
  private async flushWarnings(state: TaskState, warningsBefore: number): Promise<void> {
    if (state.warnings.length > warningsBefore) {
      await this.stateStore.saveState(state);
    }
  }

  private async runWithFallback(
    primary: RouteDecision,
    difficulty: Parameters<ModelRouter["fallbackRoutes"]>[1],
    mission: MissionBrief,
    node: WorkflowNode,
    options: ExecutionOptions,
    priorOutputs: ReadonlyMap<string, string> = new Map(),
    outputTokensOverride?: number
  ): Promise<{ route: RouteDecision; usage: Usage; latencyMs: number; retries: number; errors: string[]; toolsUsed: string[]; content: string; fallbackUsed: boolean }> {
    const errors: string[] = [];
    const toolsUsed: string[] = [];
    const routes = [primary, ...this.router.fallbackRoutes(primary, difficulty)];
    const toolConfig = this.buildToolConfig(options);
    for (const [index, route] of routes.entries()) {
      const provider = this.providers.find((item) => item.providerId === route.providerId);
      if (!provider) {
        errors.push(`${route.providerId}/${route.modelId}: provider_not_registered`);
        continue;
      }
      try {
        const request = this.buildRequest(route, mission, node, options, provider, priorOutputs, toolConfig, difficulty, outputTokensOverride);
        let content = "";
        let usage: Usage | null = null;
        let latencyMs = 0;
        let localRetries = 0;
        let routeMetadata: Record<string, unknown> | undefined;
        let callOutcome: { content: string; usage: Usage; latencyMs: number; retries: number; metadata: Record<string, unknown> | undefined } | null = null;

        if (toolConfig.active) {
          const loop = await this.runToolLoop(provider, request, toolConfig, errors, toolsUsed, options.retryPolicy ?? null);
          if (!loop.ok) continue;
          callOutcome = { content: loop.content, usage: loop.usage, latencyMs: loop.latencyMs, retries: loop.retries, metadata: loop.metadata };
        } else {
          if (options.preferStreaming === true && typeof provider.stream === "function") {
            const streamed = await this.streamRoute(provider, request);
            if (streamed) {
              callOutcome = { content: streamed.content, usage: streamed.usage, latencyMs: streamed.latencyMs, retries: 0, metadata: streamed.metadata };
            }
          }
          if (!callOutcome) {
            const call = await this.callWithRetry(provider, request, options.retryPolicy ?? null);
            const result = call.result;
            if (result.success !== true) {
              errors.push(`${route.providerId}/${route.modelId}: ${result.error?.code ?? "UNKNOWN_ERROR"}${result.error?.message ? ` ${redactSecrets(result.error.message)}` : ""}`);
              continue;
            }
            if (result.finishReason === "error") {
              errors.push(`${route.providerId}/${route.modelId}: finish_reason_error`);
              continue;
            }
            callOutcome = {
              content: typeof result.content === "string" ? result.content : "",
              usage: result.usage,
              latencyMs: result.latencyMs,
              retries: call.retries,
              metadata: result.metadata,
            };
          }
        }
        content = callOutcome.content;
        usage = callOutcome.usage;
        latencyMs = callOutcome.latencyMs;
        localRetries = callOutcome.retries;
        routeMetadata = callOutcome.metadata;

        if (typeof content !== "string" || content.length === 0) {
          errors.push(`${route.providerId}/${route.modelId}: empty_response`);
          continue;
        }
        if (!usage || !isValidUsage(usage)) {
          errors.push(`${route.providerId}/${route.modelId}: malformed_response`);
          continue;
        }
        if (options.outputSchema) {
          const schemaErrors = validateJsonAgainstSchema(extractJsonObject(content), options.outputSchema, "$");
          if (schemaErrors.length > 0) {
            errors.push(`${route.providerId}/${route.modelId}: schema_invalid ${schemaErrors.slice(0, 5).map((e) => `${e.path}:${e.message}`).join("; ")}`);
            continue;
          }
        }

        const synthetic: ProviderExecutionResult = {
          success: true,
          content,
          providerId: provider.providerId,
          modelId: route.modelId,
          usage,
          latencyMs,
          finishReason: "stop",
          metadata: routeMetadata,
        };
        await this.reconcileQuota(provider, route, synthetic);
        return {
          route,
          usage,
          latencyMs,
          retries: index + localRetries,
          errors: errors.map((e) => redactSecrets(e)),
          toolsUsed,
          content,
          fallbackUsed: index > 0,
        };
      } catch (error) {
        const code = provider.classifyError(error);
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`${route.providerId}/${route.modelId}: ${code}${message ? ` ${redactSecrets(message)}` : ""}`);
      }
    }
    throw new Error(errors.map((e) => redactSecrets(e)).join("; ") || "provider_failure");
  }

  private buildToolConfig(options: ExecutionOptions): { active: boolean; definitions: ToolDefinition[] | undefined; allowlist: Set<string> } {
    const allowlist = new Set(options.toolAllowlist ?? []);
    if (options.toolAllowlist === undefined) return { active: false, definitions: undefined, allowlist };
    const registry = createSafeToolRegistry();
    const definitions = registry
      .list()
      .filter((tool) => allowlist.has(tool.name))
      .map((tool) => ({ name: tool.name, description: tool.description, argsSchema: tool.argsSchema }));
    return { active: true, definitions: definitions.length > 0 ? definitions : undefined, allowlist };
  }

  private buildRequest(
    route: RouteDecision,
    mission: MissionBrief,
    node: WorkflowNode,
    options: ExecutionOptions,
    provider: ProviderAdapter,
    priorOutputs: ReadonlyMap<string, string>,
    toolConfig: { definitions: ToolDefinition[] | undefined },
    difficulty: Parameters<ModelRouter["fallbackRoutes"]>[1],
    outputTokensOverride?: number
  ): CompletionRequest {
    const sections: ContextSection[] = [
      { name: "المهمة", content: mission.objective, priority: 100 },
      { name: "تعليمات العقدة", content: nodeInstructions(node), priority: 90 },
      { name: "السياق", content: mission.context, priority: 80 },
      { name: "القيود", content: mission.constraints.join("\n"), priority: 70 },
      { name: "الموارد", content: mission.resources.join("\n"), priority: 60 },
      { name: "معايير النجاح", content: mission.successCriteria.join("\n"), priority: 50 },
    ];
    if (priorOutputs.size > 0) {
      sections.push({
        name: "النتائج السابقة",
        content: [...priorOutputs.entries()].map(([nodeId, text]) => `[${nodeId}]\n${truncate(text, MAX_PRIOR_OUTPUT_CHARS)}`).join("\n\n"),
        priority: 40,
      });
    }
    if (this.sessionMemory) {
      const memorySection = this.sessionMemory.render(mission.taskId);
      if (memorySection) {
        sections.push({ name: "الذاكرة", content: memorySection.replace(/^## الذاكرة\n/u, ""), priority: 35 });
      }
    }
    const modelEntry = provider.listModels?.().find((m) => m.modelId === route.modelId);
    const contextWindow = modelEntry?.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW;
    const expectedOutput = outputTokensOverride ?? Math.min(node.expectedTokens, difficulty.expectedOutputTokens);
    const budget = budgetForModel(contextWindow, expectedOutput);
    const assembled = this.assembler.assemble(sections, budget);

    return {
      taskId: mission.taskId,
      nodeId: node.nodeId,
      modelId: route.modelId,
      inputTokens: assembled.totalTokens,
      outputTokens: expectedOutput,
      prompt: assembled.prompt,
      systemPrompt: undefined,
      outputSchema: options.outputSchema ?? undefined,
      tools: toolConfig.definitions,
      signal: options.signal,
    };
  }

  private async runToolLoop(
    provider: ProviderAdapter,
    request: CompletionRequest,
    toolConfig: { definitions: ToolDefinition[] | undefined; allowlist: Set<string> },
    errors: string[],
    toolsUsed: string[],
    retryPolicy: import("./retry.ts").RetryPolicy | null
  ): Promise<{ ok: boolean; content: string; usage: Usage; latencyMs: number; retries: number; metadata: Record<string, unknown> | undefined }> {
    const registry = createSafeToolRegistry();
    const maxIterations = MAX_TOOL_ITERATIONS;
    const toolHistory: ToolMessage[] = [];
    let content = "";
    let usage: Usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, timestamp: nowIso(), source: "ESTIMATED" };
    let latencyMs = 0;
    let retries = 0;
    let metadata: Record<string, unknown> | undefined;

    for (let iteration = 0; iteration <= maxIterations; iteration += 1) {
      const call = await this.callWithRetry(provider, { ...request, tools: toolConfig.definitions, toolHistory }, retryPolicy);
      retries += call.retries;
      const result = call.result;
      if (result.success !== true) {
        errors.push(`${provider.providerId}/${request.modelId}: ${result.error?.code ?? "UNKNOWN_ERROR"}${result.error?.message ? ` ${redactSecrets(result.error.message)}` : ""}`);
        return { ok: false, content: "", usage, latencyMs, retries, metadata };
      }
      if (result.finishReason === "error") {
        errors.push(`${provider.providerId}/${request.modelId}: finish_reason_error`);
        return { ok: false, content: "", usage, latencyMs, retries, metadata };
      }
      content = typeof result.content === "string" ? result.content : "";
      usage = result.usage;
      latencyMs = result.latencyMs;
      metadata = result.metadata;

      const calls = result.toolCalls ?? [];
      if (calls.length === 0) return { ok: true, content, usage, latencyMs, retries, metadata };
      if (iteration >= maxIterations) {
        errors.push(`${provider.providerId}/${request.modelId}: tool_loop_bound_exceeded`);
        return { ok: false, content: "", usage, latencyMs, retries, metadata };
      }

      toolHistory.push({ role: "assistant", content, toolCalls: calls });
      for (const callResult of calls) {
        if (!toolConfig.allowlist.has(callResult.name)) {
          toolHistory.push({ role: "tool", toolCallId: callResult.id, content: `tool_denied:${callResult.name} خارج قائمة الأدوات المسموحة.` });
          errors.push(`${provider.providerId}/${request.modelId}: tool_denied:${callResult.name}`);
          continue;
        }
        if (!registry.has(callResult.name)) {
          toolHistory.push({ role: "tool", toolCallId: callResult.id, content: `tool_unknown:${callResult.name} غير مسجلة في النظام.` });
          errors.push(`${provider.providerId}/${request.modelId}: tool_unknown:${callResult.name}`);
          continue;
        }
        const outcome = await registry.execute(callResult.name, callResult.arguments, callResult.id);
        toolsUsed.push(callResult.name);
        toolHistory.push({ role: "tool", toolCallId: outcome.toolCallId, content: formatToolResult(outcome) });
      }
    }

    errors.push(`${provider.providerId}/${request.modelId}: tool_loop_bound_exceeded`);
    return { ok: false, content: "", usage, latencyMs, retries, metadata };
  }

  private async callWithRetry(
    provider: ProviderAdapter,
    request: CompletionRequest,
    retryPolicy: import("./retry.ts").RetryPolicy | null
  ): Promise<{ result: ProviderExecutionResult; retries: number }> {
    let attempt = 0;
    const policy = retryPolicy;
    for (;;) {
      let result: ProviderExecutionResult;
      try {
        result = await provider.execute(request);
      } catch (error) {
        const code = provider.classifyError(error);
        if (policy && attempt < policy.maxRetries && isRetryableErrorClass(code)) {
          attempt += 1;
          await sleep(backoffDelayMs(policy, attempt));
          continue;
        }
        throw error;
      }
      if (policy && result.success !== true && attempt < policy.maxRetries && isRetryableErrorClass(result.error?.code ?? "UNKNOWN_ERROR")) {
        const retryAfterSeconds = result.metadata?.retryAfterSeconds as number | undefined;
        attempt += 1;
        await sleep(backoffDelayMs(policy, attempt, retryAfterSeconds));
        continue;
      }
      return { result, retries: attempt };
    }
  }

  private async streamRoute(provider: ProviderAdapter, request: CompletionRequest): Promise<{ content: string; usage: Usage; latencyMs: number; metadata: Record<string, unknown> | undefined } | null> {
    if (typeof provider.stream !== "function") return null;
    try {
      const result = await provider.stream(request, () => {});
      if (result.success !== true) return null;
      if (result.finishReason === "error") return null;
      if (typeof result.content !== "string" || result.content.length === 0) return null;
      if (!isValidUsage(result.usage)) return null;
      return { content: result.content, usage: result.usage, latencyMs: result.latencyMs, metadata: result.metadata };
    } catch {
      return null;
    }
  }

  private async recordFailure(
    mission: MissionBrief,
    nodeId: string,
    phase: FailurePhase,
    code: string,
    message: string,
    route: RouteDecision | null,
    attempt: number,
    runId?: string | null
  ): Promise<void> {
    if (!this.failureLedger) return;
    await this.failureLedger.record({ taskId: mission.taskId, nodeId, phase, code, message, route, attempt, runId });
  }

  /** Phase 8 — quota snapshot for traces; never fabricated (null when unknown). */
  private quotaSnapshot(providerId: string): RunTrace["quota"] {
    const provider = this.providers.find((item) => item.providerId === providerId);
    const quota = provider?.getAccount().quota;
    if (!quota) return null;
    return { source: quota.source, remainingRequests: quota.rpmRemaining, remainingTokens: quota.tpmRemaining };
  }

  private async reconcileQuota(provider: ProviderAdapter, route: RouteDecision, result: ProviderExecutionResult): Promise<void> {
    if (!this.accountRegistry) return;
    const account = provider.getAccount();
    if (account.authenticationMethod === "mock") {
      // Mock providers consume quota internally; sync the resulting state into the registry.
      const quota = provider.getAccount().quota;
      if (quota) this.accountRegistry.updateQuota(route.accountResourceId, quota);
      return;
    }
    // Real providers do not self-consume; reconcile centrally. UNKNOWN quota (null) is never fabricated.
    if (!account.quota) return;
    try {
      const headers = result.metadata?.rateLimitHeaders as Record<string, string> | undefined;
      let updated: AccountResource = account;
      if (headers && this.quotaManager) {
        updated = this.quotaManager.updateFromHeaders(updated, route.providerId, headers);
      } else {
        const tokens = result.usage.totalTokens || (result.usage.inputTokens + result.usage.outputTokens);
        updated = consumeQuota(updated, tokens);
      }
      if (updated.quota) this.accountRegistry.updateQuota(route.accountResourceId, updated.quota);
    } catch {
      // Post-execution bookkeeping must never turn a successful execution into a failure.
      // The provider's own enforcement still guards real quota on the next call.
    }
  }
}

function isValidUsage(usage: Usage): boolean {
  if (!usage || typeof usage !== "object") return false;
  const values = [usage.inputTokens, usage.outputTokens, usage.totalTokens];
  if (!values.every((value) => Number.isFinite(value) && value >= 0)) return false;
  return usage.totalTokens >= usage.inputTokens && usage.totalTokens >= usage.outputTokens;
}

function nodeInstructions(node: WorkflowNode): string {
  const lines = [`العقدة: ${node.title} (${node.kind})`];
  if (node.verification.length > 0) lines.push(`التحقق: ${node.verification.join("; ")}`);
  if (node.outputRef) lines.push(`المخرج المرجعي: ${node.outputRef}`);
  return lines.join("\n");
}

function truncate(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

function trace(
  taskId: string,
  nodeId: string,
  agent: string,
  model: string | null,
  inputTokens: number,
  outputTokens: number,
  latencyMs: number,
  result: RunTrace["result"],
  errors: string[],
  retries: number,
  toolsUsed: string[] = ["provider_adapter"],
  meta: { runId?: string | null; providerId?: string | null; accountResourceId?: string | null; fallbackUsed?: boolean; recoveryAttempts?: number; quota?: RunTrace["quota"] } = {}
): RunTrace {
  return {
    traceId: `trace_${taskId}_${nodeId}_${Date.now()}`,
    taskId,
    nodeId,
    agent,
    model,
    promptVersion: "phase1-mock",
    skillVersion: "phase1",
    toolsUsed,
    inputTokens,
    outputTokens,
    latencyMs,
    result,
    errors,
    retries,
    runId: meta.runId ?? null,
    providerId: meta.providerId ?? null,
    accountResourceId: meta.accountResourceId ?? null,
    fallbackUsed: meta.fallbackUsed ?? false,
    recoveryAttempts: meta.recoveryAttempts ?? 0,
    quota: meta.quota ?? null,
    configurationId: "phase1-local-mock",
    redactionStatus: "redacted",
    timestamp: nowIso()
  };
}
