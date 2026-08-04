import type { DifficultyProfile, MissionBrief, WorkflowNode, WorkflowPlan } from "./types.ts";
import { nowIso } from "./ids.ts";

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
