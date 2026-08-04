import type { InterfaceMode, ResultReport, TaskState, WorkflowPlan } from "./types.ts";

export class HumanInterfaceAgent {
  renderStatus(mode: InterfaceMode, state: TaskState, plan?: WorkflowPlan): string {
    if (mode === "simple") {
      return `الحالة: ${arabicStatus(state.status)}\nالخطوة الحالية: ${state.currentNodeId ?? "لا توجد"}`;
    }
    if (mode === "advanced") {
      return [
        "AI OS Status",
        `الحالة: ${arabicStatus(state.status)}`,
        `Task ID: ${state.taskId}`,
        `Current node: ${state.currentNodeId ?? "none"}`,
        `Completed: ${state.completedNodeIds.join(", ") || "none"}`,
        `Failed: ${state.failedNodeIds.join(", ") || "none"}`,
        `Approvals: ${state.approvals.length}`,
        `Routes: ${state.routeHistory.map((route) => route.modelId).join(", ") || "none"}`,
        `Plan nodes: ${plan?.nodes.length ?? 0}`
      ].join("\n");
    }
    return [
      `الحالة: ${arabicStatus(state.status)}`,
      `التقدم: ${state.completedNodeIds.length}/${plan?.nodes.length ?? 0} خطوات`,
      `الخطوة الحالية: ${state.currentNodeId ?? "لا توجد"}`,
      state.failedNodeIds.length ? `مشاكل: ${state.failedNodeIds.join(", ")}` : "مشاكل: لا توجد مشاكل مسجلة"
    ].join("\n");
  }

  renderReport(report: ResultReport, mode: InterfaceMode): string {
    const base = [
      "تقرير AI OS",
      `الهدف: ${report.objective}`,
      `النتيجة: ${report.finalResult}`,
      `التقييم: ${report.qualityAssessment}`
    ];
    if (mode === "simple") return base.join("\n");
    base.push(`العمل المنجز: ${report.workCompleted.join("، ") || "لا يوجد"}`);
    base.push(`المشاكل المتبقية: ${report.remainingIssues.join("، ") || "لا توجد"}`);
    if (mode === "advanced") {
      base.push(`Agents: ${report.agentsUsed.join(", ")}`);
      base.push(`Models: ${report.modelsUsed.join(", ")}`);
      base.push(`Tokens: ${report.tokensConsumed}`);
      base.push(`Retries: ${report.retries}`);
    }
    return base.join("\n");
  }
}

export class ResultsReporter {
  createReport(state: TaskState, plan: WorkflowPlan, objective: string): ResultReport {
    const completed = plan.nodes.filter((node) => state.completedNodeIds.includes(node.nodeId));
    const failed = plan.nodes.filter((node) => state.failedNodeIds.includes(node.nodeId));
    const models = [...new Set(state.routeHistory.map((route) => route.modelId))];
    return {
      taskId: state.taskId,
      objective,
      finalResult: state.status === "completed" ? "اكتمل تنفيذ المهمة في بيئة mock محلية." : "لم تكتمل المهمة بعد.",
      workCompleted: completed.map((node) => node.title),
      agentsUsed: [...new Set(completed.map((node) => node.assignedTo))],
      modelsUsed: models,
      toolsUsed: ["local_state_store", "mock_provider", "local_trace_store"],
      tokensConsumed: state.routeHistory.reduce((sum, route) => sum + route.estimatedInputTokens + route.estimatedOutputTokens, 0),
      quotaImpact: state.routeHistory.map((route) => `${route.providerId}/${route.modelId}: mock quota consumed`),
      failures: failed.map((node) => node.error ?? node.nodeId),
      retries: Math.max(0, state.routeHistory.length - completed.length),
      qualityAssessment: failed.length === 0 ? "جيد لمرحلة Phase 1 mock؛ يحتاج مزودين حقيقيين لاحقا." : "يحتاج معالجة المشاكل المسجلة.",
      remainingIssues: state.status === "completed" ? ["لا توجد مزودات حقيقية متصلة بعد"] : ["المهمة غير مكتملة"],
      recommendations: ["الاستمرار إلى Phase 2 بعد اعتماد Phase 1", "إضافة مزود حقيقي واحد فقط بعد مراجعة السياسة والموافقة"]
    };
  }
}

function arabicStatus(status: TaskState["status"]): string {
  const map: Record<TaskState["status"], string> = {
    created: "تم الإنشاء",
    running: "قيد التنفيذ",
    blocked: "متوقف بانتظار موافقة",
    failed: "فشل",
    completed: "مكتمل",
    interrupted: "متوقف مؤقتا ويمكن استئنافه"
  };
  return map[status];
}
