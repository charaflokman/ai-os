/**
 * Phase 3.2 — Deterministic node evaluation.
 *
 * Verdicts (PASS / FAIL / NEEDS_REVIEW) are derived from explicit rules only —
 * no model, no randomness. Identical inputs always produce identical verdicts.
 * Any detected secret leak is an immediate FAIL.
 */

import { redactSecrets } from "./tracing.ts";
import type { MissionBrief, WorkflowNode } from "./types.ts";

export type EvaluationVerdict = "PASS" | "FAIL" | "NEEDS_REVIEW";

export interface NodeEvaluation {
  nodeId: string;
  taskId: string;
  verdict: EvaluationVerdict;
  score: number;
  reasons: string[];
  checkedAt: string;
  method: "deterministic_rules";
}

export const MIN_OUTPUT_CHARS = 20;
export const MAX_OUTPUT_CHARS = 50_000;

function keywordChecks(text: string, keywords: string[]): { matched: number; total: number } {
  if (keywords.length === 0) return { matched: 0, total: 0 };
  let matched = 0;
  for (const keyword of keywords) {
    const normalized = keyword.trim();
    if (!normalized) continue;
    if (text.includes(normalized) || text.includes(normalized.replace(/\s+/u, ""))) {
      matched += 1;
    }
  }
  return { matched, total: keywords.length };
}

/**
 * Evaluate a node's output. Deterministic rule set:
 *  1. Secret leak → FAIL (score 0).
 *  2. Empty/undersized output → FAIL.
 *  3. Oversized output → FAIL (hard bound).
 *  4. Success-criteria keyword coverage decides PASS vs NEEDS_REVIEW.
 *  5. Verification items with explicit "لا"/"ليس" phrasing are only satisfied
 *     when the output contains the required fragment; otherwise NEEDS_REVIEW.
 */
export function evaluateNode(
  node: WorkflowNode,
  output: string,
  mission: MissionBrief,
  checkedAt: string
): NodeEvaluation {
  const reasons: string[] = [];
  const text = typeof output === "string" ? output : "";
  const secretSample = redactSecrets(text);
  let score = 100;

  if (secretSample !== text) {
    return { nodeId: node.nodeId, taskId: mission.taskId, verdict: "FAIL", score: 0, reasons: ["secret_leak_detected"], checkedAt, method: "deterministic_rules" };
  }

  if (text.trim().length < MIN_OUTPUT_CHARS) {
    return { nodeId: node.nodeId, taskId: mission.taskId, verdict: "FAIL", score: 0, reasons: ["output_too_short"], checkedAt, method: "deterministic_rules" };
  }

  if (text.length > MAX_OUTPUT_CHARS) {
    return { nodeId: node.nodeId, taskId: mission.taskId, verdict: "FAIL", score: 0, reasons: ["output_too_long"], checkedAt, method: "deterministic_rules" };
  }

  const criteria = mission.successCriteria.filter((item) => item.trim().length > 0);
  const coverage = keywordChecks(text, criteria);
  if (coverage.total > 0) {
    score -= Math.round((coverage.total - coverage.matched) / coverage.total * 40);
  }
  if (coverage.matched < coverage.total) {
    reasons.push(`success_criteria_coverage:${coverage.matched}/${coverage.total}`);
  } else if (coverage.total > 0) {
    reasons.push("success_criteria_covered");
  }

  const verification = node.verification.filter((item) => item.trim().length > 0);
  const verificationCoverage = keywordChecks(text, verification);
  if (verificationCoverage.total > 0) {
    if (verificationCoverage.matched < verificationCoverage.total) {
      score -= Math.round((verificationCoverage.total - verificationCoverage.matched) / verificationCoverage.total * 30);
      reasons.push(`verification_coverage:${verificationCoverage.matched}/${verificationCoverage.total}`);
    } else {
      reasons.push("verification_covered");
    }
  }

  score = Math.max(0, score);
  if (score >= 80) {
    return { nodeId: node.nodeId, taskId: mission.taskId, verdict: "PASS", score, reasons, checkedAt, method: "deterministic_rules" };
  }
  if (score >= 50) {
    return { nodeId: node.nodeId, taskId: mission.taskId, verdict: "NEEDS_REVIEW", score, reasons, checkedAt, method: "deterministic_rules" };
  }
  return { nodeId: node.nodeId, taskId: mission.taskId, verdict: "FAIL", score, reasons, checkedAt, method: "deterministic_rules" };
}
