import type { JsonSchema } from "./schema.ts";
import { validateJsonAgainstSchema } from "./schema.ts";
import { redactSecrets } from "./tracing.ts";

export type RiskLevel = "low" | "medium" | "high";

export interface Skill {
  id: string;
  name: string;
  description: string;
  version: string;
  capabilities: string[];
  requiredTools: string[];
  inputRequirements: string;
  outputType: string;
  riskLevel: RiskLevel;
  permissions: string[];
  supportedAgents: string[];
  metadata: Record<string, unknown>;
}

export interface ExecutableTool {
  id: string;
  name: string;
  description: string;
  version: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  capabilities: string[];
  riskLevel: RiskLevel;
  permissions: string[];
  execute(args: any, context?: Record<string, unknown>): Promise<ToolExecutionResult>;
}

export interface ToolExecutionResult {
  success: boolean;
  output: string;
  metadata: Record<string, unknown>;
  error?: string;
}

// ---------------------------------------------------------------------------
// Skill & Tool Registries
// ---------------------------------------------------------------------------

export class SkillRegistry {
  private readonly skills = new Map<string, Skill>();

  registerSkill(skill: Skill): void {
    if (!skill || typeof skill.id !== "string" || !skill.id) {
      throw new Error("SkillRegistry: Invalid skill definition.");
    }
    if (this.skills.has(skill.id)) {
      throw new Error(`SkillRegistry: Skill "${skill.id}" is already registered.`);
    }
    this.skills.set(skill.id, { ...skill });
  }

  getSkill(id: string): Skill | undefined {
    const s = this.skills.get(id);
    return s ? { ...s } : undefined;
  }

  listSkills(): Skill[] {
    return Array.from(this.skills.values()).map((s) => ({ ...s }));
  }

  findByCapability(capability: string): Skill[] {
    return this.listSkills().filter((s) => s.capabilities.includes(capability));
  }

  findByTool(toolId: string): Skill[] {
    return this.listSkills().filter((s) => s.requiredTools.includes(toolId));
  }

  removeSkill(id: string): boolean {
    return this.skills.delete(id);
  }
}

export class ExecutableToolRegistry {
  private readonly tools = new Map<string, ExecutableTool>();

  registerTool(tool: ExecutableTool): void {
    if (!tool || typeof tool.id !== "string" || !tool.id) {
      throw new Error("ExecutableToolRegistry: Invalid tool definition.");
    }
    if (this.tools.has(tool.id)) {
      throw new Error(`ExecutableToolRegistry: Tool "${tool.id}" is already registered.`);
    }
    // Validation of schema structure
    if (!tool.inputSchema || typeof tool.inputSchema !== "object") {
      throw new Error("ExecutableToolRegistry: Tool inputSchema is malformed.");
    }
    this.tools.set(tool.id, tool);
  }

  getTool(id: string): ExecutableTool | undefined {
    return this.tools.get(id);
  }

  listTools(): ExecutableTool[] {
    return Array.from(this.tools.values());
  }

  findByCapability(capability: string): ExecutableTool[] {
    return this.listTools().filter((t) => t.capabilities.includes(capability));
  }

  removeTool(id: string): boolean {
    return this.tools.delete(id);
  }
}

// ---------------------------------------------------------------------------
// Executable Tool implementations (pure & deterministic)
// ---------------------------------------------------------------------------

export class TextTransformTool implements ExecutableTool {
  readonly id = "text.transform";
  readonly name = "Text Transform Tool";
  readonly description = "Transforms case or reverses string values.";
  readonly version = "1.0.0";
  readonly capabilities = ["text_processing"];
  readonly riskLevel = "low" as const;
  readonly permissions = ["workspace.read", "workspace.write"];
  readonly inputSchema: JsonSchema = {
    type: "object",
    required: ["text", "operation"],
    properties: {
      text: { type: "string" },
      operation: { type: "string", enum: ["uppercase", "lowercase", "reverse"] },
    },
  };

  async execute(args: { text: string; operation: string }): Promise<ToolExecutionResult> {
    const text = args.text ?? "";
    let output = "";
    if (args.operation === "uppercase") {
      output = text.toUpperCase();
    } else if (args.operation === "lowercase") {
      output = text.toLowerCase();
    } else if (args.operation === "reverse") {
      output = text.split("").reverse().join("");
    }
    return { success: true, output, metadata: { charCount: text.length } };
  }
}

export class DataInspectTool implements ExecutableTool {
  readonly id = "data.inspect";
  readonly name = "Data Inspect Tool";
  readonly description = "Inspects structured object properties and sizes.";
  readonly version = "1.0.0";
  readonly capabilities = ["analysis", "inspect"];
  readonly riskLevel = "low" as const;
  readonly permissions = ["workspace.read"];
  readonly inputSchema: JsonSchema = {
    type: "object",
    required: ["data"],
    properties: {
      data: { type: "object" },
    },
  };

  async execute(args: { data: Record<string, any> }): Promise<ToolExecutionResult> {
    const data = args.data ?? {};
    const keys = Object.keys(data);
    const report = {
      keys,
      attributesCount: keys.length,
      types: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v])),
    };
    return { success: true, output: JSON.stringify(report), metadata: {} };
  }
}

export class WorkflowValidateTool implements ExecutableTool {
  readonly id = "workflow.validate";
  readonly name = "Workflow Validate Tool";
  readonly description = "Verifies dependency integrity across task steps.";
  readonly version = "1.0.0";
  readonly capabilities = ["testing", "validation"];
  readonly riskLevel = "low" as const;
  readonly permissions = ["workspace.read"];
  readonly inputSchema: JsonSchema = {
    type: "object",
    required: ["steps"],
    properties: {
      steps: { type: "array" },
    },
  };

  async execute(args: { steps: any[] }): Promise<ToolExecutionResult> {
    const steps = args.steps ?? [];
    const stepIds = new Set(steps.map((s) => s.stepId).filter(Boolean));
    const broken: string[] = [];
    for (const step of steps) {
      for (const dep of step.dependsOn ?? []) {
        if (!stepIds.has(dep)) broken.push(`${step.stepId} -> ${dep}`);
      }
    }
    const report = {
      valid: broken.length === 0,
      brokenIntegrity: broken,
    };
    return { success: true, output: JSON.stringify(report), metadata: {} };
  }
}

export class JsonParseTool implements ExecutableTool {
  readonly id = "json.parse";
  readonly name = "JSON Parse Tool";
  readonly description = "Parses JSON safely.";
  readonly version = "1.0.0";
  readonly capabilities = ["data_processing"];
  readonly riskLevel = "low" as const;
  readonly permissions = [];
  readonly inputSchema: JsonSchema = {
    type: "object",
    required: ["json"],
    properties: {
      json: { type: "string" },
    },
  };

  async execute(args: { json: string }): Promise<ToolExecutionResult> {
    try {
      const parsed = JSON.parse(args.json);
      return { success: true, output: JSON.stringify(parsed), metadata: {} };
    } catch (e) {
      return { success: false, output: "", error: `parse_error: ${e instanceof Error ? e.message : String(e)}`, metadata: {} };
    }
  }
}

export class WebSearchTool implements ExecutableTool {
  readonly id = "web.search";
  readonly name = "Web Search Tool";
  readonly description = "Executes search query across mock index.";
  readonly version = "1.0.0";
  readonly capabilities = ["web_search", "search"];
  readonly riskLevel = "medium" as const;
  readonly permissions = ["network.request"];
  readonly inputSchema: JsonSchema = {
    type: "object",
    required: ["query"],
    properties: {
      query: { type: "string" },
    },
  };

  async execute(args: { query: string }): Promise<ToolExecutionResult> {
    const results = [
      { title: `Mock Result for ${args.query}`, snippet: `Found several occurrences of ${args.query} in mock search indexes.` },
    ];
    return { success: true, output: JSON.stringify(results), metadata: { resultCount: 1 } };
  }
}

// ---------------------------------------------------------------------------
// Security Broker & Approval Gate Integration
// ---------------------------------------------------------------------------

export interface ExecutionContext {
  taskId: string;
  agentId: string;
  permissions: string[];
  approvals?: Record<string, boolean>;
  auditTrail?: { append: (event: any) => Promise<void> };
}

export const SYSTEM_ALLOWED_PERMISSIONS = [
  "workspace.read",
  "workspace.write",
  "network.request",
  "filesystem",
  "network",
  "process",
  "credentials",
  "memory",
  "external_agent",
  "automation"
] as const;

export class ToolExecutionBroker {
  private readonly toolRegistry: ExecutableToolRegistry;

  constructor(toolRegistry: ExecutableToolRegistry) {
    this.toolRegistry = toolRegistry;
  }

  async executeTool(toolId: string, args: unknown, context: ExecutionContext): Promise<ToolExecutionResult> {
    const tool = this.toolRegistry.getTool(toolId);
    if (!tool) {
      return { success: false, output: "", error: `tool_not_found:${toolId}`, metadata: {} };
    }

    // Security Gate: Check for unsupported privilege escalation permissions
    for (const perm of tool.permissions) {
      if (!SYSTEM_ALLOWED_PERMISSIONS.includes(perm as any)) {
        const errorMsg = `security_block: Tool "${toolId}" requested unsupported permission "${perm}" and is rejected.`;
        return { success: false, output: "", error: errorMsg, metadata: {} };
      }
    }

    // 1. Audit start
    if (context.auditTrail) {
      await context.auditTrail.append({
        level: "info",
        event: "tool_started",
        taskId: context.taskId,
        nodeId: toolId,
        data: { agentId: context.agentId, riskLevel: tool.riskLevel }
      });
    }

    // 2. Input Validation
    const validationErrors = validateJsonAgainstSchema(args, tool.inputSchema);
    if (validationErrors.length > 0) {
      const errorMsg = `schema_validation_failed: ${validationErrors.map((e) => `${e.path}: ${e.message}`).join("; ")}`;
      if (context.auditTrail) {
        await context.auditTrail.append({
          level: "error",
          event: "tool_failed",
          taskId: context.taskId,
          nodeId: toolId,
          data: { error: errorMsg }
        });
      }
      return { success: false, output: "", error: errorMsg, metadata: {} };
    }

    // 3. Permissions enforcement
    for (const perm of tool.permissions) {
      if (!context.permissions.includes(perm)) {
        const errorMsg = `permission_denied: Agent "${context.agentId}" lacks required permission "${perm}".`;
        if (context.auditTrail) {
          await context.auditTrail.append({
            level: "warn",
            event: "tool_blocked",
            taskId: context.taskId,
            nodeId: toolId,
            data: { reason: errorMsg }
          });
        }
        return { success: false, output: "", error: errorMsg, metadata: {} };
      }
    }

    // 4. Risk / Human Approval integration
    if (tool.riskLevel === "high" || tool.riskLevel === "medium") {
      const approved = context.approvals?.[toolId] === true;
      if (!approved && tool.riskLevel === "high") {
        const errorMsg = `approval_required: Tool "${toolId}" is classified as HIGH risk and requires human approval.`;
        if (context.auditTrail) {
          await context.auditTrail.append({
            level: "warn",
            event: "tool_requires_approval",
            taskId: context.taskId,
            nodeId: toolId,
            data: { reason: errorMsg }
          });
        }
        return { success: false, output: "", error: errorMsg, metadata: {} };
      }
    }

    // 5. Execution
    try {
      const result = await tool.execute(args, context);
      if (result.success) {
        if (context.auditTrail) {
          await context.auditTrail.append({
            level: "info",
            event: "tool_completed",
            taskId: context.taskId,
            nodeId: toolId,
            data: { result: "success" }
          });
        }
        return { success: true, output: redactSecrets(result.output), metadata: result.metadata };
      } else {
        const errorMsg = redactSecrets(result.error ?? "tool_execution_failed");
        if (context.auditTrail) {
          await context.auditTrail.append({
            level: "error",
            event: "tool_failed",
            taskId: context.taskId,
            nodeId: toolId,
            data: { error: errorMsg }
          });
        }
        return { success: false, output: "", error: errorMsg, metadata: {} };
      }
    } catch (err) {
      const errorMsg = redactSecrets(err instanceof Error ? err.message : String(err));
      if (context.auditTrail) {
        await context.auditTrail.append({
          level: "error",
          event: "tool_failed",
          taskId: context.taskId,
          nodeId: toolId,
          data: { error: errorMsg }
        });
      }
      return { success: false, output: "", error: errorMsg, metadata: {} };
    }
  }
}

// ---------------------------------------------------------------------------
// Factory helper for Default Systems
// ---------------------------------------------------------------------------

export function createDefaultSkillRegistry(): SkillRegistry {
  const registry = new SkillRegistry();

  const skillsList: Skill[] = [
    {
      id: "skill_research",
      name: "Research Skill",
      description: "Perform queries and pull research data.",
      version: "1.0.0",
      capabilities: ["research", "sources"],
      requiredTools: ["web.search"],
      inputRequirements: "query parameter",
      outputType: "json array",
      riskLevel: "medium",
      permissions: ["network.request"],
      supportedAgents: ["research_agent"],
      metadata: {},
    },
    {
      id: "skill_analysis",
      name: "Analysis Skill",
      description: "Inspect attributes and keys of structured datasets.",
      version: "1.0.0",
      capabilities: ["analysis"],
      requiredTools: ["data.inspect"],
      inputRequirements: "data object",
      outputType: "json report",
      riskLevel: "low",
      permissions: ["workspace.read"],
      supportedAgents: ["evaluator", "research_agent"],
      metadata: {},
    },
    {
      id: "skill_coding",
      name: "Coding Skill",
      description: "Modifies text and formats string blocks.",
      version: "1.0.0",
      capabilities: ["coding"],
      requiredTools: ["text.transform"],
      inputRequirements: "text parameter",
      outputType: "string text",
      riskLevel: "low",
      permissions: ["workspace.write"],
      supportedAgents: ["implementation_agent"],
      metadata: {},
    },
    {
      id: "skill_testing",
      name: "Testing Skill",
      description: "Verifies workflow structure and step constraints.",
      version: "1.0.0",
      capabilities: ["testing", "validation"],
      requiredTools: ["workflow.validate"],
      inputRequirements: "steps array",
      outputType: "json validation report",
      riskLevel: "low",
      permissions: ["workspace.read"],
      supportedAgents: ["verification_service"],
      metadata: {},
    },
  ];

  for (const s of skillsList) registry.registerSkill(s);
  return registry;
}

export function createDefaultToolRegistry(): ExecutableToolRegistry {
  const registry = new ExecutableToolRegistry();
  registry.registerTool(new TextTransformTool());
  registry.registerTool(new DataInspectTool());
  registry.registerTool(new WorkflowValidateTool());
  registry.registerTool(new JsonParseTool());
  registry.registerTool(new WebSearchTool());
  return registry;
}
