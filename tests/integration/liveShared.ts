/**
 * Shared support for the live integration suites (the `_live.test.ts` files
 * under tests/integration).
 *
 * NOT a test file: excluded from both `npm test` (tests/*.test.ts) and
 * `npm run test:integration` (tests/integration/*_live.test.ts) globs.
 *
 * Phase 4 G5 — executor-level quota reconciliation fixture: mirrors the
 * phase2.9 `realRouter` wiring but with a single real provider and a live
 * credential. The executor reconciles the account quota through the real
 * provider: header-driven (source "api") when rate-limit headers arrive,
 * token consumption otherwise. All requests stay bounded (small prompts,
 * tight maxTokens) so a live run remains cheap.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { rm } from "node:fs/promises";
import type { TestContext } from "node:test";

import { PolicyEngine } from "../../src/core/policy.ts";
import { ModelRouter } from "../../src/core/router.ts";
import { WorkflowExecutor } from "../../src/core/executor.ts";
import { AccountRegistry } from "../../src/core/accountRegistry.ts";
import { QuotaManager } from "../../src/core/quotaManager.ts";
import { FileStateStore } from "../../src/core/state.ts";
import { LocalTraceStore } from "../../src/core/tracing.ts";
import { nowIso } from "../../src/core/ids.ts";
import { createAnthropicPolicy } from "../../src/providers/anthropic/anthropicFactory.ts";
import { createOpenAIPolicy } from "../../src/providers/openai/openaiFactory.ts";
import { createOpenRouterPolicy } from "../../src/providers/openrouter/openrouterFactory.ts";
import { createOllamaPolicy } from "../../src/providers/local/ollamaFactory.ts";
import type { JsonSchema } from "../../src/core/schema.ts";
import type {
  AccountResource,
  DifficultyProfile,
  MissionBrief,
  ProviderPolicy,
  QuotaSnapshot,
  WorkflowPlan,
} from "../../src/core/types.ts";
import type { ProviderAdapter } from "../../src/providers/types.ts";
import { type ToolDefinition } from "../../src/core/tools.ts";

/** Bounded JSON schema for the structured-output live test. */
export const OUTPUT_SCHEMA: JsonSchema = {
  type: "object",
  required: ["result"],
  properties: { result: { type: "string" } },
  additionalProperties: false,
};

/** Safe, deterministic tool definition for the tool wire-format live test. */
export const EVALUATE_TOOL: ToolDefinition = {
  name: "math.evaluate",
  description: "Evaluate a mathematical expression and return the numeric result.",
  argsSchema: {
    type: "object",
    required: ["expression"],
    properties: { expression: { type: "string" } },
  },
};

export function makeLiveAccount(
  providerId: string,
  accountResourceId: string,
  modelIds: string[],
  authenticationMethod: AccountResource["authenticationMethod"] = "api_key",
): AccountResource {
  return {
    accountResourceId,
    providerId,
    accountIdentifier: `${providerId}-live`,
    authenticationMethod,
    policyStatus: "ALLOWED",
    enabled: true,
    availableModels: modelIds,
    quota: liveQuota(providerId, accountResourceId),
    lastPolicyVerification: null,
  };
}

export function liveQuota(providerId: string, accountResourceId: string): QuotaSnapshot {
  return {
    quotaSnapshotId: `quota_${accountResourceId}`,
    providerId,
    accountResourceId,
    capturedAt: nowIso(),
    rpmLimit: 60,
    tpmLimit: 120_000,
    rpdLimit: 1000,
    rpmRemaining: 60,
    tpmRemaining: 120_000,
    rpdRemaining: 1000,
    creditsRemaining: null,
    resetAt: new Date(Date.now() + 86_400_000).toISOString(),
    source: "manual",
    confidence: "high",
  };
}

export function allowPolicy(providerId: string): ProviderPolicy {
  const base = providerId.startsWith("anthropic") ? createAnthropicPolicy(providerId)
    : providerId.startsWith("openai") ? createOpenAIPolicy(providerId)
    : providerId.startsWith("openrouter") ? createOpenRouterPolicy(providerId)
    : createOllamaPolicy(providerId);
  return { ...base, policyStatus: "ALLOWED", reviewRequiredBeforeUse: false };
}

export function liveMission(taskId: string): MissionBrief {
  return {
    taskId,
    objective: "Phase 4 live quota reconciliation",
    successCriteria: ["ok"],
    context: "",
    requiredOutput: "text",
    constraints: [],
    resources: [],
    deadline: null,
    qualityTarget: "balanced",
    riskLevel: "low",
    userApprovalPolicy: "autonomous_low_risk",
    knownUnknowns: [],
    openQuestions: [],
  };
}

export function livePlan(taskId: string): WorkflowPlan {
  return {
    taskId,
    planId: `p_${taskId}`,
    nodes: [
      {
        nodeId: "n1",
        kind: "research",
        title: "single node",
        status: "pending",
        dependsOn: [],
        assignedTo: "agent",
        expectedTokens: 500,
        verification: [],
        requiresApproval: false,
      },
    ],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
}

export function liveDifficulty(): DifficultyProfile {
  return {
    reasoningComplexity: "low",
    codingComplexity: "low",
    researchComplexity: "low",
    contextRequirements: "small",
    toolComplexity: "none",
    uncertainty: "low",
    risk: "low",
    expectedInputTokens: 2000,
    expectedOutputTokens: 1000,
    expectedToolCalls: 0,
  };
}

export interface ReconcileOutcome {
  status: string;
  before: QuotaSnapshot;
  after: QuotaSnapshot;
}

/**
 * Runs one real, bounded mission through the executor with registry +
 * quota manager wired, then returns the registry quota before/after.
 * Mirrors phase2.9 J5/J6 wiring with a single live provider.
 */
export async function reconcileQuotaLive(
  provider: ProviderAdapter,
  modelId: string,
  t: TestContext,
): Promise<ReconcileOutcome> {
  const root = join(tmpdir(), `phase4_live_${Math.random().toString(36).slice(2)}`);
  t.after(() => rm(root, { recursive: true, force: true }));

  const account = makeLiveAccount(
    provider.getAccount().providerId,
    provider.getAccount().accountResourceId,
    [modelId],
    provider.getAccount().authenticationMethod,
  );
  const accountRegistry = new AccountRegistry();
  accountRegistry.register(account);
  const quotaManager = new QuotaManager();
  const router = new ModelRouter([provider], new PolicyEngine([allowPolicy(account.providerId)]));
  const executor = new WorkflowExecutor([provider], router, new FileStateStore(root), new LocalTraceStore(root), accountRegistry, quotaManager);

  const mission = liveMission(`t_live_${Math.random().toString(36).slice(2, 8)}`);
  const result = await executor.execute(mission, livePlan(mission.taskId));
  const after = accountRegistry.get(account.accountResourceId)!.quota!;
  return { status: result.state.status, before: account.quota!, after };
}

export { extractJsonObject, validateJsonAgainstSchema } from "../../src/core/schema.ts";
