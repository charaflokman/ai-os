import type { DifficultyProfile, MissionBrief } from "./types.ts";
import { estimateOutputTokensForObjective, estimateTokens } from "./tokenEstimator.ts";

export class TaskDifficultyAgent {
  assess(mission: MissionBrief): DifficultyProfile {
    const objective = mission.objective.toLowerCase();
    const coding = /\b(code|implement|build|debug|refactor|api|cli|test|database|frontend|backend)\b/u.test(objective);
    const complex = /\b(complex|architecture|multi[-\s]?agent|production|distributed|security|workflow|orchestrator|system)\b/u.test(objective);
    const research = /\b(research|source|citation|policy|compare|literature|official)\b/u.test(objective);
    const contextLarge = mission.resources.length > 3 || mission.context.length > 1200 || complex;

    return {
      reasoningComplexity: complex ? "high" : coding || research ? "medium" : "low",
      codingComplexity: coding ? (complex ? "high" : "medium") : "low",
      researchComplexity: research ? (complex ? "high" : "medium") : "low",
      contextRequirements: contextLarge ? "large" : mission.context.length > 300 ? "medium" : "small",
      toolComplexity: coding && research ? "multi_tool" : coding || research ? "simple" : "none",
      uncertainty: mission.knownUnknowns.length > 0 || mission.openQuestions.length > 0 ? "high" : complex ? "medium" : "low",
      risk: mission.riskLevel,
      expectedInputTokens: estimateTokens([mission.objective, mission.context, mission.constraints.join(" "), mission.resources.join(" ")].join(" ")),
      expectedOutputTokens: estimateOutputTokensForObjective(mission.objective),
      expectedToolCalls: coding && research ? 6 : coding || research ? 3 : 1
    };
  }
}
