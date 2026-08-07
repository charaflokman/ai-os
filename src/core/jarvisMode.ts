export interface JarvisMode {
  id: string;
  name: string;
  description: string;
  preferredAgents: string[];
  preferredSkills: string[];
  preferredTools: string[];
  preferredWorkflows: string[];
  permissions: string[];
}

export const DEFAULT_JARVIS_MODES: JarvisMode[] = [
  {
    id: "GENERAL",
    name: "General Mode",
    description: "Standard operational context for simple assists, scheduling, and general chats.",
    preferredAgents: ["results_reporter", "natural_writing_editorial_agent"],
    preferredSkills: [],
    preferredTools: ["text.transform", "json.parse"],
    preferredWorkflows: [],
    permissions: ["workspace.read"],
  },
  {
    id: "AUTOMATION",
    name: "Automation Mode",
    description: "Enables multi-agent background tasks, continuous automation, and scheduled triggers.",
    preferredAgents: ["task_workflow_orchestrator", "verification_service"],
    preferredSkills: ["skill_testing"],
    preferredTools: ["workflow.validate"],
    preferredWorkflows: ["daily_hygiene_workflow", "batch_archive_workflow"],
    permissions: ["workspace.read", "workspace.write"],
  },
  {
    id: "DEVELOPMENT",
    name: "Development Mode",
    description: "Deep implementation, refactoring, code quality, and testing pipeline environments.",
    preferredAgents: ["implementation_agent", "verification_service", "evaluator"],
    preferredSkills: ["skill_coding", "skill_testing"],
    preferredTools: ["text.transform", "workflow.validate", "json.parse"],
    preferredWorkflows: ["build_and_deploy_flow"],
    permissions: ["workspace.read", "workspace.write"],
  },
  {
    id: "RESEARCH",
    name: "Research Mode",
    description: "Intense fact-gathering, source aggregation, data inspection, and verification.",
    preferredAgents: ["research_agent", "evaluator"],
    preferredSkills: ["skill_research", "skill_analysis"],
    preferredTools: ["web.search", "data.inspect"],
    preferredWorkflows: ["market_scout_flow"],
    permissions: ["workspace.read", "network.request"],
  },
  {
    id: "COMMUNICATION",
    name: "Communication Mode",
    description: "Optimize copy, editorial writing, translation, and structured reporting.",
    preferredAgents: ["natural_writing_editorial_agent", "results_reporter"],
    preferredSkills: [],
    preferredTools: ["text.transform"],
    preferredWorkflows: [],
    permissions: ["workspace.read"],
  },
  {
    id: "FILES",
    name: "Files Mode",
    description: "Local workspace files hygiene, cleanups, sorting, and metadata extraction.",
    preferredAgents: ["evaluator"],
    preferredSkills: ["skill_analysis"],
    preferredTools: ["data.inspect"],
    preferredWorkflows: ["clean_stale_tasks_flow"],
    permissions: ["workspace.read", "workspace.write"],
  },
  {
    id: "SYSTEM",
    name: "System Mode",
    description: "Operating system diagnostics, first-run setup connection checks, and health updates.",
    preferredAgents: ["task_workflow_orchestrator", "verification_service"],
    preferredSkills: ["skill_testing"],
    preferredTools: ["workflow.validate"],
    preferredWorkflows: ["system_check_flow"],
    permissions: ["workspace.read"],
  },
  {
    id: "PROJECT",
    name: "Project Mode",
    description: "High-level goal decomposition, context assembler, and milestone reports.",
    preferredAgents: ["task_workflow_orchestrator", "results_reporter", "evaluator"],
    preferredSkills: ["skill_analysis"],
    preferredTools: ["data.inspect", "json.parse"],
    preferredWorkflows: [],
    permissions: ["workspace.read", "workspace.write"],
  },
];

/**
 * ModeManager — JARVIS active mode selector and contextual governance.
 *
 * Manages mode registrations, active state, and retrieves preferred configurations.
 */
export class ModeManager {
  private readonly modes = new Map<string, JarvisMode>();
  private activeModeId = "GENERAL";

  constructor() {
    for (const mode of DEFAULT_JARVIS_MODES) {
      this.registerMode(mode);
    }
  }

  /**
   * Registers a new JARVIS Mode descriptor.
   */
  registerMode(mode: JarvisMode): void {
    if (!mode || typeof mode.id !== "string" || !mode.id) {
      throw new Error("ModeManager: Invalid mode descriptor.");
    }
    if (this.modes.has(mode.id)) {
      throw new Error(`ModeManager: Mode "${mode.id}" is already registered.`);
    }
    // Verify permission boundary rules
    const validPermissions = ["workspace.read", "workspace.write", "network.request"];
    for (const p of mode.permissions) {
      if (!validPermissions.includes(p)) {
        throw new Error(`ModeManager: Unauthorized permission requested by Mode "${mode.id}": "${p}".`);
      }
    }
    this.modes.set(mode.id, { ...mode });
  }

  /**
   * Retrieves registered mode details.
   */
  getMode(id: string): JarvisMode | undefined {
    const mode = this.modes.get(id);
    return mode ? { ...mode } : undefined;
  }

  /**
   * Returns list of all registered JARVIS modes.
   */
  listModes(): JarvisMode[] {
    return Array.from(this.modes.values()).map((m) => ({ ...m }));
  }

  /**
   * Retrieves the currently active JARVIS Mode.
   */
  getActiveMode(): JarvisMode {
    const active = this.getMode(this.activeModeId);
    if (!active) {
      // Fallback fallback
      return DEFAULT_JARVIS_MODES[0];
    }
    return active;
  }

  /**
   * Switches the active JARVIS Mode.
   */
  switchMode(id: string): void {
    if (!this.modes.has(id)) {
      throw new Error(`ModeManager: Cannot switch to unknown JARVIS Mode "${id}".`);
    }
    this.activeModeId = id;
  }

  /**
   * Retrieves the current context permissions based on the active mode.
   */
  getActivePermissions(): string[] {
    return [...this.getActiveMode().permissions];
  }

  /**
   * Checks whether a specific agent is preferred under the active mode.
   */
  isAgentPreferred(agentId: string): boolean {
    return this.getActiveMode().preferredAgents.includes(agentId);
  }

  /**
   * Checks whether a specific tool is preferred under the active mode.
   */
  isToolPreferred(toolId: string): boolean {
    return this.getActiveMode().preferredTools.includes(toolId);
  }

  /**
   * Checks whether a specific skill is preferred under the active mode.
   */
  isSkillPreferred(skillId: string): boolean {
    return this.getActiveMode().preferredSkills.includes(skillId);
  }
}
