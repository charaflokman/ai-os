import type { ExecutionResult, IntakeAnswers, IntakeResult } from "./types.ts";
import { DailyMissionIntakeAgent } from "./intake.ts";
import { ExecutiveAgent } from "./executive.ts";
import { HumanInterfaceAgent } from "./reporting.ts";

export class MasterAgent {
  private readonly ui = new HumanInterfaceAgent();
  private readonly intakeAgent: DailyMissionIntakeAgent;
  private readonly executiveAgent: ExecutiveAgent;

  constructor(
    intakeAgent: DailyMissionIntakeAgent,
    executiveAgent: ExecutiveAgent
  ) {
    this.intakeAgent = intakeAgent;
    this.executiveAgent = executiveAgent;
  }

  processIntake(input: IntakeAnswers): IntakeResult {
    return this.intakeAgent.createMission(input);
  }

  async executeMission(input: IntakeAnswers): Promise<{ intake: IntakeResult; execution?: ExecutionResult; formattedStatus?: string }> {
    const intake = this.processIntake(input);
    if (!intake.complete || !intake.mission) {
      return { intake };
    }

    const execution = await this.executiveAgent.runSupervisedMission(intake.mission);
    const formattedStatus = this.ui.renderStatus("normal", execution.state);

    return {
      intake,
      execution,
      formattedStatus
    };
  }
}
