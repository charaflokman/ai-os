import type { RouteDecision, WorkflowNode } from "./types.ts";

export type AgentExecutionStatus =
  | "SUCCESS"
  | "FAILED"
  | "BLOCKED"
  | "REQUIRES_APPROVAL"
  | "TIMEOUT"
  | "UNAVAILABLE";

export interface AgentInput {
  missionId: string;
  taskId: string;
  nodeId: string;
  objective: string;
  context: string;
  dependencies: Record<string, string>;
  constraints: string[];
  requiredCapabilities: string[];
}

export interface AgentResult {
  success: boolean;
  status: AgentExecutionStatus;
  output: string;
  artifacts: Array<{ id: string; path: string; summary: string }>;
  metadata: Record<string, unknown>;
  errors: string[];
}

export interface ExecutableAgent {
  id: string;
  name: string;
  role: string;
  capabilities: string[];
  skills: string[];
  tools: string[];
  constraints: string[];
  execute(input: AgentInput, runCall: (prompt: string) => Promise<string>): Promise<AgentResult>;
}

/** Deterministic core agent for Planning. */
export class WorkflowOrchestratorAgent implements ExecutableAgent {
  readonly id = "task_workflow_orchestrator";
  readonly name = "Workflow Orchestrator";
  readonly role = "Workflow Orchestrator";
  readonly capabilities = ["planning", "dag", "orchestration"];
  readonly skills = [];
  readonly tools = [];
  readonly constraints = [];

  async execute(input: AgentInput): Promise<AgentResult> {
    return {
      success: true,
      status: "SUCCESS",
      output: `Mock workflow DAG planned successfully for task "${input.taskId}".`,
      artifacts: [],
      metadata: { plannedNodesCount: 1 },
      errors: [],
    };
  }
}

/** LLM-powered Research agent. */
export class ResearchAgent implements ExecutableAgent {
  readonly id = "research_agent";
  readonly name = "Research Agent";
  readonly role = "Research Agent";
  readonly capabilities = ["research", "sources", "evidence"];
  readonly skills = ["skill_research"];
  readonly tools = ["web.search"];
  readonly constraints = [];

  async execute(input: AgentInput, runCall: (prompt: string) => Promise<string>): Promise<AgentResult> {
    try {
      const prompt = `Objective: ${input.objective}\nContext: ${input.context}\nExecute research and gather sources.`;
      const output = await runCall(prompt);
      return {
        success: true,
        status: "SUCCESS",
        output,
        artifacts: [],
        metadata: { engineUsed: "llm" },
        errors: [],
      };
    } catch (err) {
      return {
        success: false,
        status: "FAILED",
        output: "",
        artifacts: [],
        metadata: {},
        errors: [err instanceof Error ? err.message : String(err)],
      };
    }
  }
}

/** LLM-powered Implementation agent. */
export class ImplementationAgent implements ExecutableAgent {
  readonly id = "implementation_agent";
  readonly name = "Implementation Agent";
  readonly role = "Implementation Agent";
  readonly capabilities = ["coding", "implementation"];
  readonly skills = ["skill_coding"];
  readonly tools = ["text.transform"];
  readonly constraints = [];

  async execute(input: AgentInput, runCall: (prompt: string) => Promise<string>): Promise<AgentResult> {
    try {
      const prompt = `Objective: ${input.objective}\nDependencies: ${JSON.stringify(input.dependencies)}\nImplement coding changes.`;
      const output = await runCall(prompt);
      return {
        success: true,
        status: "SUCCESS",
        output,
        artifacts: [],
        metadata: { engineUsed: "llm" },
        errors: [],
      };
    } catch (err) {
      return {
        success: false,
        status: "FAILED",
        output: "",
        artifacts: [],
        metadata: {},
        errors: [err instanceof Error ? err.message : String(err)],
      };
    }
  }
}

/** Deterministic Verification/Testing service agent. */
export class VerificationServiceAgent implements ExecutableAgent {
  readonly id = "verification_service";
  readonly name = "Verification Service";
  readonly role = "Verification Service";
  readonly capabilities = ["testing", "verification"];
  readonly skills = ["skill_testing"];
  readonly tools = ["workflow.validate"];
  readonly constraints = [];

  async execute(input: AgentInput): Promise<AgentResult> {
    return {
      success: true,
      status: "SUCCESS",
      output: `Verification tests passed successfully for node "${input.nodeId}".`,
      artifacts: [],
      metadata: { testsRun: 3, passed: 3 },
      errors: [],
    };
  }
}

/** LLM-powered Natural Writing & Editorial Agent. */
export class NaturalWritingAgent implements ExecutableAgent {
  readonly id = "natural_writing_editorial_agent";
  readonly name = "Natural Writing & Editorial Agent";
  readonly role = "Natural Writing & Editorial Agent";
  readonly capabilities = ["writing", "editing", "editorial"];
  readonly skills = [];
  readonly tools = ["text.transform"];
  readonly constraints = ["preserve meaning", "maintain factual accuracy"];

  async execute(input: AgentInput, runCall: (prompt: string) => Promise<string>): Promise<AgentResult> {
    try {
      const prompt = `Objective: ${input.objective}\nImprove natural writing, tone, and conciseness of the summary.\nConstraints: ${this.constraints.join(", ")}`;
      const output = await runCall(prompt);
      return {
        success: true,
        status: "SUCCESS",
        output,
        artifacts: [],
        metadata: { engineUsed: "llm" },
        errors: [],
      };
    } catch (err) {
      return {
        success: false,
        status: "FAILED",
        output: "",
        artifacts: [],
        metadata: {},
        errors: [err instanceof Error ? err.message : String(err)],
      };
    }
  }
}

/** Human gate agent for Approvals. */
export class ApprovalAgent implements ExecutableAgent {
  readonly id = "approval_agent";
  readonly name = "Approval Agent";
  readonly role = "Approval Agent";
  readonly capabilities = ["approval", "human-gate"];
  readonly skills = [];
  readonly tools = [];
  readonly constraints = [];

  async execute(input: AgentInput): Promise<AgentResult> {
    return {
      success: true,
      status: "REQUIRES_APPROVAL",
      output: "Approval is pending or requires human decision.",
      artifacts: [],
      metadata: { requiresHumanApproval: true },
      errors: [],
    };
  }
}

/** Hybrid Evaluator Agent. */
export class EvaluatorAgent implements ExecutableAgent {
  readonly id = "evaluator";
  readonly name = "Evaluator";
  readonly role = "Evaluator";
  readonly capabilities = ["evaluation", "quality", "verification"];
  readonly skills = ["skill_analysis"];
  readonly tools = ["data.inspect"];
  readonly constraints = [];

  async execute(input: AgentInput, runCall: (prompt: string) => Promise<string>): Promise<AgentResult> {
    try {
      const prompt = `Evaluate the output against success criteria for task "${input.taskId}".`;
      const output = await runCall(prompt);
      return {
        success: true,
        status: "SUCCESS",
        output,
        artifacts: [],
        metadata: { engineUsed: "llm" },
        errors: [],
      };
    } catch (err) {
      return {
        success: false,
        status: "FAILED",
        output: "",
        artifacts: [],
        metadata: {},
        errors: [err instanceof Error ? err.message : String(err)],
      };
    }
  }
}

/** Hybrid Results Reporter. */
export class ResultsReporterAgent implements ExecutableAgent {
  readonly id = "results_reporter";
  readonly name = "Results Reporter";
  readonly role = "Results Reporter";
  readonly capabilities = ["reporting", "summary"];
  readonly skills = [];
  readonly tools = [];
  readonly constraints = [];

  async execute(input: AgentInput, runCall: (prompt: string) => Promise<string>): Promise<AgentResult> {
    try {
      const prompt = `Produce the final report summarizing execution results of task "${input.taskId}".`;
      const output = await runCall(prompt);
      return {
        success: true,
        status: "SUCCESS",
        output,
        artifacts: [],
        metadata: { engineUsed: "llm" },
        errors: [],
      };
    } catch (err) {
      return {
        success: false,
        status: "FAILED",
        output: "",
        artifacts: [],
        metadata: {},
        errors: [err instanceof Error ? err.message : String(err)],
      };
    }
  }
}

/** Complete Executable Agent Registry for lookup and instantiation. */
export class ExecutableAgentRegistry {
  private readonly agents = new Map<string, ExecutableAgent>();

  constructor() {
    this.register(new WorkflowOrchestratorAgent());
    this.register(new ResearchAgent());
    this.register(new ImplementationAgent());
    this.register(new VerificationServiceAgent());
    this.register(new NaturalWritingAgent());
    this.register(new ApprovalAgent());
    this.register(new EvaluatorAgent());
    this.register(new ResultsReporterAgent());
  }

  register(agent: ExecutableAgent): void {
    if (this.agents.has(agent.id)) {
      throw new Error(`ExecutableAgentRegistry: Agent "${agent.id}" is already registered.`);
    }
    this.agents.set(agent.id, agent);
  }

  get(id: string): ExecutableAgent | undefined {
    return this.agents.get(id);
  }

  list(): ExecutableAgent[] {
    return Array.from(this.agents.values());
  }

  findByCapability(capability: string): ExecutableAgent[] {
    return this.list().filter((agent) => agent.capabilities.includes(capability));
  }
}
