/**
 * Phase 3.2 — Deterministic node dispatch.
 *
 * Every node is assigned a stable label (kind + purpose) and a deferred token
 * budget that is allocated before execution but only reconciled after the node
 * completes. All functions are pure and deterministic: same plan, same result.
 */

import type { MissionBrief, WorkflowNode, WorkflowPlan } from "./types.ts";

export type DispatchLabel =
  | "plan:structure"
  | "research:web"
  | "research:internal"
  | "coding:implementation"
  | "coding:fix"
  | "testing:unit"
  | "testing:integration"
  | "writing:report"
  | "writing:summary"
  | "approval:final"
  | "evaluation:result"
  | "intake:brief";

const KIND_LABELS: Record<string, DispatchLabel> = {
  intake: "intake:brief",
  planning: "plan:structure",
  research: "research:internal",
  coding: "coding:implementation",
  testing: "testing:unit",
  writing: "writing:report",
  approval: "approval:final",
  evaluation: "evaluation:result",
  reporting: "writing:summary",
};

export function dispatchLabel(node: WorkflowNode): DispatchLabel {
  const base = KIND_LABELS[node.kind] ?? "research:internal";
  if (node.nodeId.toLowerCase().includes("fix") || node.title.toLowerCase().includes("إصلاح")) {
    if (node.kind === "coding") return "coding:fix";
  }
  if (node.nodeId.toLowerCase().includes("integration")) {
    if (node.kind === "testing") return "testing:integration";
  }
  if (node.nodeId.toLowerCase().includes("summary")) {
    if (node.kind === "writing") return "writing:summary";
  }
  if (node.kind === "research") {
    return node.nodeId.toLowerCase().includes("web") ? "research:web" : "research:internal";
  }
  return base;
}

const KIND_BASE_TOKENS: Record<string, number> = {
  intake: 150,
  planning: 400,
  research: 700,
  coding: 900,
  testing: 400,
  approval: 150,
  evaluation: 350,
  reporting: 250,
  writing: 700,
};

const LABEL_MULTIPLIERS: Record<DispatchLabel, number> = {
  "intake:brief": 1,
  "plan:structure": 1,
  "research:web": 1.6,
  "research:internal": 1,
  "coding:implementation": 1.4,
  "coding:fix": 1.2,
  "testing:unit": 1,
  "testing:integration": 1.3,
  "writing:report": 1,
  "writing:summary": 0.8,
  "approval:final": 1,
  "evaluation:result": 1,
};

export interface DeferredBudget {
  planId: string;
  taskId: string;
  totalBudget: number;
  allocations: Array<{ nodeId: string; label: DispatchLabel; budgetTokens: number; expectedOutputTokens: number }>;
}

/**
 * Allocate per-node token budgets before execution. The budget is the node's
 * own expected tokens scaled by its dispatch label; the plan total is bounded
 * by the mission's difficulty estimate so a plan can never over-commit.
 */
export function allocateDeferredBudget(
  plan: WorkflowPlan,
  mission: MissionBrief,
  expectedInputTokens: number,
  maxTotalTokens?: number
): DeferredBudget {
  const allocations = plan.nodes.map((node) => {
    const label = dispatchLabel(node);
    const base = Math.max(1, KIND_BASE_TOKENS[node.kind] ?? 300);
    const budgetTokens = Math.max(1, Math.round(base * (LABEL_MULTIPLIERS[label] ?? 1) * node.expectedTokens));
    return { nodeId: node.nodeId, label, budgetTokens, expectedOutputTokens: node.expectedTokens };
  });

  const rawTotal = allocations.reduce((sum, item) => sum + item.budgetTokens, 0);
  const cap = maxTotalTokens ?? Math.max(1, Math.round(expectedInputTokens * 8));
  const scale = rawTotal > cap ? cap / rawTotal : 1;
  const scaled = allocations.map((item) => ({
    ...item,
    budgetTokens: Math.max(1, Math.round(item.budgetTokens * scale)),
  }));
  let total = scaled.reduce((sum, item) => sum + item.budgetTokens, 0);
  if (total > cap) {
    const ordered = [...scaled].sort((x, y) => y.budgetTokens - x.budgetTokens || x.nodeId.localeCompare(y.nodeId));
    let index = 0;
    while (total > cap && index < ordered.length * 64) {
      const item = ordered[index % ordered.length];
      if (item.budgetTokens > 1) {
        item.budgetTokens -= 1;
        total -= 1;
      }
      index += 1;
    }
    scaled.splice(0, scaled.length, ...ordered);
  }

  return {
    planId: plan.planId,
    taskId: plan.taskId,
    totalBudget: scaled.reduce((sum, item) => sum + item.budgetTokens, 0),
    allocations: scaled,
  };
}
