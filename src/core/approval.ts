import type { ApprovalRequest, RiskLevel, WorkflowNode } from "./types.ts";

export class ApprovalGate {
  createRequest(taskId: string, node: WorkflowNode, riskLevel: RiskLevel): ApprovalRequest {
    return {
      taskId,
      objective: node.title,
      reason: "هذا الإجراء عالي المخاطر أو خارجي أو غير قابل للتراجع بسهولة.",
      riskLevel,
      actions: [node.kind],
      alternatives: ["تحويل الإجراء إلى خطة محلية فقط", "تأجيل الإجراء حتى موافقة المستخدم"],
      approved: false
    };
  }

  requiresApproval(node: WorkflowNode, taskRisk: RiskLevel): boolean {
    return node.requiresApproval || taskRisk === "high";
  }
}
