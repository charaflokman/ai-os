import type { ExecutionResult, MissionBrief, TaskState, WorkflowPlan } from "./types.ts";
import { WorkflowOrchestrator } from "./planner.ts";
import { WorkflowExecutor } from "./executor.ts";
import { TaskDifficultyAgent } from "./difficulty.ts";

export interface ExecutiveAssessment {
  readyForReporting: boolean;
  needsReplanning: boolean;
  reasons: string[];
}

export class ExecutiveAgent {
  private readonly difficultyAgent = new TaskDifficultyAgent();
  private readonly orchestrator: WorkflowOrchestrator;
  private readonly executor: WorkflowExecutor;

  constructor(
    orchestrator: WorkflowOrchestrator,
    executor: WorkflowExecutor
  ) {
    this.orchestrator = orchestrator;
    this.executor = executor;
  }

  evaluateProgress(state: TaskState, plan: WorkflowPlan): ExecutiveAssessment {
    const reasons: string[] = [];

    if (state.status === "failed") {
      reasons.push("توجد خطوات فاشلة تتطلب إعادة التخطيط أو تدخل.");
      return { readyForReporting: false, needsReplanning: true, reasons };
    }

    if (state.status === "blocked") {
      reasons.push("المهمة متوقفة في انتظار موافقة بشرية.");
      return { readyForReporting: false, needsReplanning: false, reasons };
    }

    if (state.completedNodeIds.length === plan.nodes.length) {
      reasons.push("جميع خطوات خطة العمل اكتملت بنجاح.");
      return { readyForReporting: true, needsReplanning: false, reasons };
    }

    reasons.push(`اكتملت ${state.completedNodeIds.length} من أصل ${plan.nodes.length} خطوات.`);
    return { readyForReporting: false, needsReplanning: false, reasons };
  }

  async runSupervisedMission(mission: MissionBrief): Promise<ExecutionResult> {
    const difficulty = this.difficultyAgent.assess(mission);
    const plan = this.orchestrator.createPlan(mission, difficulty);
    let result = await this.executor.execute(mission, plan);

    const assessment = this.evaluateProgress(result.state, plan);

    if (assessment.needsReplanning) {
      const updatedPlan = this.orchestrator.createPlan(mission, difficulty);
      result = await this.executor.execute(mission, updatedPlan);
    }

    return result;
  }
}
