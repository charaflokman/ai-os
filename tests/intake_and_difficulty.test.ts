import { test } from "node:test";
import assert from "node:assert/strict";
import { DailyMissionIntakeAgent } from "../src/core/intake.ts";
import { TaskDifficultyAgent } from "../src/core/difficulty.ts";
import { estimateTokens, estimateOutputTokensForObjective } from "../src/core/tokenEstimator.ts";

test("Token Estimator - calculates token estimates accurately", () => {
  const shortText = "build me a website";
  const tokens = estimateTokens(shortText);
  assert.ok(tokens > 0);
  assert.equal(estimateOutputTokensForObjective("simple summary"), 600);
  assert.equal(estimateOutputTokensForObjective("build full stack production app"), 2400);
});

test("Mission Intake (Scenario J) - handles simple vs ambiguous tasks adaptively", () => {
  const intake = new DailyMissionIntakeAgent();

  // Ambiguous prompt asks adaptive questions
  const ambiguous = intake.createMission({ objective: "build an app" });
  assert.equal(ambiguous.complete, false);
  assert.ok(ambiguous.questions.length > 0);

  // Complete detailed prompt produces MissionBrief directly
  const clear = intake.createMission({
    objective: "Create a CLI tool for file listing",
    requiredOutput: "CLI script with unit tests",
    constraints: ["No external API keys"],
    successCriteria: ["CLI works offline"]
  });
  assert.equal(clear.complete, true);
  assert.ok(clear.mission);
  assert.equal(clear.mission.objective, "Create a CLI tool for file listing");
});

test("Task Difficulty - assesses reasoning, coding, research, and token requirements", () => {
  const intake = new DailyMissionIntakeAgent();
  const difficultyAgent = new TaskDifficultyAgent();

  const simpleIntake = intake.createMission({
    objective: "Summarize this paragraph",
    requiredOutput: "Text summary"
  });

  const simpleDifficulty = difficultyAgent.assess(simpleIntake.mission!);
  assert.equal(simpleDifficulty.reasoningComplexity, "low");
  assert.equal(simpleDifficulty.codingComplexity, "low");

  const complexIntake = intake.createMission({
    objective: "Build a complex architecture multi-agent production system",
    requiredOutput: "Full source code",
    constraints: ["High security", "OAuth credentials"]
  });

  const complexDifficulty = difficultyAgent.assess(complexIntake.mission!);
  assert.equal(complexDifficulty.reasoningComplexity, "high");
  assert.equal(complexDifficulty.codingComplexity, "high");
  assert.equal(complexDifficulty.risk, "high");
});
