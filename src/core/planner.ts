import type { DifficultyProfile, MissionBrief, WorkflowNode, WorkflowPlan } from "./types.ts";
import { nowIso } from "./ids.ts";

export function validateWorkflowPlan(plan: WorkflowPlan): void {
  if (!plan || !Array.isArray(plan.nodes)) {
    throw new Error("invalid_workflow_plan: Plan must contain nodes array.");
  }

  const nodeIds = new Set<string>();
  const nodesMap = new Map<string, WorkflowNode>();

  for (const node of plan.nodes) {
    if (!node.nodeId || typeof node.nodeId !== "string") {
      throw new Error("invalid_workflow_plan: Node has missing or invalid nodeId.");
    }
    if (!node.kind || typeof node.kind !== "string") {
      throw new Error(`invalid_workflow_plan: Node "${node.nodeId}" has missing or invalid kind.`);
    }
    if (nodeIds.has(node.nodeId)) {
      throw new Error(`invalid_workflow_plan: Duplicate nodeId detected: "${node.nodeId}".`);
    }
    nodeIds.add(node.nodeId);
    nodesMap.set(node.nodeId, node);
  }

  // Validate dependencies
  for (const node of plan.nodes) {
    if (!Array.isArray(node.dependsOn)) {
      throw new Error(`invalid_workflow_plan: Node "${node.nodeId}" dependsOn must be an array.`);
    }
    for (const dep of node.dependsOn) {
      if (!nodesMap.has(dep)) {
        throw new Error(`invalid_workflow_plan: Node "${node.nodeId}" has missing or invalid dependency "${dep}".`);
      }
    }
  }

  // Check for circular dependencies using DFS
  const visited = new Set<string>();
  const tempMark = new Set<string>();

  function dfs(nodeId: string): void {
    if (tempMark.has(nodeId)) {
      throw new Error(`circular_dependency: Cycle detected involving node "${nodeId}".`);
    }
    if (visited.has(nodeId)) return;

    tempMark.add(nodeId);
    const node = nodesMap.get(nodeId)!;
    for (const dep of node.dependsOn) {
      dfs(dep);
    }
    tempMark.delete(nodeId);
    visited.add(nodeId);
  }

  for (const node of plan.nodes) {
    if (!visited.has(node.nodeId)) {
      dfs(node.nodeId);
    }
  }
}

export class WorkflowOrchestrator {
  createPlan(mission: MissionBrief, difficulty: DifficultyProfile): WorkflowPlan {
    const nodes: WorkflowNode[] = [
      node("plan", "planning", "تحويل Mission Brief إلى خطة تنفيذ", [], "task_workflow_orchestrator", 250, ["الخطة تحتوي خطوات قابلة للتحقق"], false)
    ];

    if (difficulty.researchComplexity !== "low") {
      nodes.push(node("research", "research", "جمع الأدلة والمصادر المطلوبة", ["plan"], "research_agent", 900, ["كل claim مهم له مصدر"], false));
    }

    if (difficulty.codingComplexity !== "low") {
      nodes.push(node("implementation", "coding", "تنفيذ التغيير المطلوب", [nodes.at(-1)?.nodeId ?? "plan"], "implementation_agent", 1400, ["الكود موجود ومحدود النطاق"], false));
      nodes.push(node("tests", "testing", "تشغيل الاختبارات والتحقق", ["implementation"], "verification_service", 500, ["الاختبارات تمر"], false));
    }

    if (/\b(write|edit|email|article|report|copy|content|document)\b/iu.test(mission.objective)) {
      nodes.push(node("editorial", "writing", "تحسين الصياغة الطبيعية والتحرير", [nodes.at(-1)?.nodeId ?? "plan"], "natural_writing_editorial_agent", 400, ["الصياغة واضحة وطبيعية وتحافظ على المعنى"], false));
    }

    if (mission.riskLevel === "high") {
      nodes.push(node("approval", "approval", "طلب موافقة بشرية قبل إجراء عالي المخاطر", [nodes.at(-1)?.nodeId ?? "plan"], "approval_agent", 100, ["الموافقة محفوظة أو الإجراء متوقف"], true));
    }

    nodes.push(node("evaluation", "evaluation", "تقييم النتيجة", [nodes.at(-1)?.nodeId ?? "plan"], "evaluator", 350, ["التقييم يطابق Success Criteria"], false));
    nodes.push(node("report", "reporting", "إعداد التقرير النهائي", ["evaluation"], "results_reporter", 250, ["التقرير مفهوم للمستخدم"], false));

    const createdAt = nowIso();
    return {
      taskId: mission.taskId,
      planId: `plan_${mission.taskId}`,
      nodes,
      createdAt,
      updatedAt: createdAt
    };
  }
}

function node(
  nodeId: string,
  kind: WorkflowNode["kind"],
  title: string,
  dependsOn: string[],
  assignedTo: string,
  expectedTokens: number,
  verification: string[],
  requiresApproval: boolean
): WorkflowNode {
  return { nodeId, kind, title, status: "pending", dependsOn, assignedTo, expectedTokens, verification, requiresApproval };
}
