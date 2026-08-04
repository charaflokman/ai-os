import type { WorkflowPlan, WorkflowNode } from "./types.ts";
import { readJsonStrict, writeJsonAtomic } from "./atomicStore.ts";

/**
 * Phase 19 (roadmap 3.2) — Agent Foundation.
 *
 * A single authoritative registry of the agents that actually exist in the
 * execution graph. The IDs are the real `assignedTo` values produced by
 * WorkflowOrchestrator.createPlan (src/core/planner.ts) — nothing invented,
 * no phantom inventory. Consumers (plan views, task observers, future UI)
 * resolve an agent id against this registry instead of hard-coding roles.
 *
 * This module is additive and has no runtime side effects: it imports no
 * provider adapters and touches no stores. It is pure data + deterministic
 * lookups, so it is safe to compose anywhere without new IPC.
 */

export type AgentKind =
  | "llm"
  | "deterministic_service"
  | "hybrid"
  | "human_gate";

export interface AgentDefinition {
  /** Stable id used in plan node `assignedTo` (e.g. "evaluator"). */
  id: string;
  /** Human role label (single source of truth for this id). */
  role: string;
  /** Primitive classification: llm / deterministic_service / hybrid / human_gate. */
  kind: AgentKind;
  /** Free-form capability tags used by findByCapability. */
  capabilities: string[];
  /** Model capabilities the agent's work requires (empty = any capable model). */
  requiredModelCapabilities: string[];
  /** Closed allowlist of tools the agent may use (empty = no tools). */
  toolAllowlist: string[];
  /** Permission hints (descriptive; enforcement stays in the executor). */
  permissions: string[];
  /** Preferred model hint (a modelId or "" to leave routing to the router). */
  defaultModelHint: string;
}

export interface AgentPlanNodeView {
  nodeId: string;
  kind: WorkflowNode["kind"];
  title: string;
  status: WorkflowNode["status"];
  agentId: string;
  agentRole: string;
  agentKind: AgentKind;
  dependsOn: string[];
  expectedTokens: number;
  requiresApproval: boolean;
}

const defaultAgents: readonly AgentDefinition[] = [
  {
    id: "task_workflow_orchestrator",
    role: "Workflow Orchestrator",
    kind: "deterministic_service",
    capabilities: ["planning", "dag", "orchestration"],
    requiredModelCapabilities: [],
    toolAllowlist: [],
    permissions: ["construct plan graph", "assign nodes"],
    defaultModelHint: "",
  },
  {
    id: "research_agent",
    role: "Research Agent",
    kind: "llm",
    capabilities: ["research", "sources", "evidence"],
    requiredModelCapabilities: ["reasoning", "long-context"],
    toolAllowlist: [],
    permissions: ["collect evidence and sources"],
    defaultModelHint: "",
  },
  {
    id: "implementation_agent",
    role: "Implementation Agent",
    kind: "llm",
    capabilities: ["coding", "implementation"],
    requiredModelCapabilities: ["coding", "reasoning"],
    toolAllowlist: [],
    permissions: ["implement scoped change"],
    defaultModelHint: "",
  },
  {
    id: "verification_service",
    role: "Verification Service",
    kind: "deterministic_service",
    capabilities: ["testing", "verification"],
    requiredModelCapabilities: [],
    toolAllowlist: [],
    permissions: ["run tests and verify"],
    defaultModelHint: "",
  },
  {
    id: "natural_writing_editorial_agent",
    role: "Natural Writing & Editorial Agent",
    kind: "llm",
    capabilities: ["writing", "editing", "editorial"],
    requiredModelCapabilities: ["writing"],
    toolAllowlist: [],
    permissions: ["improve naturalness while preserving meaning"],
    defaultModelHint: "",
  },
  {
    id: "approval_agent",
    role: "Approval Agent",
    kind: "human_gate",
    capabilities: ["approval", "human-gate"],
    requiredModelCapabilities: [],
    toolAllowlist: [],
    permissions: ["request human approval for high-risk actions"],
    defaultModelHint: "",
  },
  {
    id: "evaluator",
    role: "Evaluator",
    kind: "hybrid",
    capabilities: ["evaluation", "quality", "verification"],
    requiredModelCapabilities: ["reasoning"],
    toolAllowlist: [],
    permissions: ["judge output against success criteria"],
    defaultModelHint: "",
  },
  {
    id: "results_reporter",
    role: "Results Reporter",
    kind: "hybrid",
    capabilities: ["reporting", "summary"],
    requiredModelCapabilities: [],
    toolAllowlist: [],
    permissions: ["produce the final task report"],
    defaultModelHint: "",
  },
];

const noopAgent: AgentDefinition = {
  id: "",
  role: "Unknown",
  kind: "deterministic_service",
  capabilities: [],
  requiredModelCapabilities: [],
  toolAllowlist: [],
  permissions: [],
  defaultModelHint: "",
};

function copy(agent: AgentDefinition): AgentDefinition {
  return {
    ...agent,
    capabilities: [...agent.capabilities],
    requiredModelCapabilities: [...agent.requiredModelCapabilities],
    toolAllowlist: [...agent.toolAllowlist],
    permissions: [...agent.permissions],
  };
}

export class AgentRegistry {
  private readonly agents = new Map<string, AgentDefinition>();

  /** Register a single agent definition. Duplicate ids are rejected (fail-closed). */
  register(definition: AgentDefinition): void {
    if (!definition || typeof definition.id !== "string" || !definition.id) {
      throw new Error("AgentRegistry: تعريف وكيل بدون id غير صالح.");
    }
    if (this.agents.has(definition.id)) {
      throw new Error(`AgentRegistry: الوكيل "${definition.id}" مسجل مسبقًا.`);
    }
    this.agents.set(definition.id, copy(definition));
  }

  /** Register many definitions in one call (validates before any write). */
  registerMany(definitions: Iterable<AgentDefinition>): void {
    const next = new Map(this.agents);
    for (const definition of definitions) {
      if (!definition || typeof definition.id !== "string" || !definition.id) {
        throw new Error("AgentRegistry: تعريف وكيل بدون id غير صالح.");
      }
      if (next.has(definition.id)) {
        throw new Error(`AgentRegistry: الوكيل "${definition.id}" مسجل مسبقًا.`);
      }
      next.set(definition.id, copy(definition));
    }
    for (const [id, agent] of next) this.agents.set(id, agent);
  }

  get(agentId: string): AgentDefinition | undefined {
    const agent = this.agents.get(agentId);
    return agent ? copy(agent) : undefined;
  }

  list(): AgentDefinition[] {
    return Array.from(this.agents.values()).map(copy);
  }

  has(agentId: string): boolean {
    return this.agents.has(agentId);
  }

  findByCapability(capability: string): AgentDefinition[] {
    return Array.from(this.agents.values())
      .filter((agent) => agent.capabilities.includes(capability))
      .map(copy);
  }

  /** Resolve with a safe fallback so unknown ids never throw downstream. */
  resolve(agentId: string): AgentDefinition {
    return this.get(agentId) ?? { ...noopAgent, id: agentId, role: agentId };
  }

  get size(): number {
    return this.agents.size;
  }
}

/** The real agent inventory — exactly the ids used by WorkflowOrchestrator. */
export function createDefaultAgentRegistry(): AgentRegistry {
  const registry = new AgentRegistry();
  registry.registerMany(defaultAgents);
  return registry;
}

/* ------------------------------------------------------------------ */
/* Phase 3.2 — User-facing persisted agent store.                      */
/*                                                                     */
/* The spec's richer Agent schema (name/description/role/model/skills/ */
/* tools/permissions/contextWindow/maxTokens/temperature/systemPrompt/ */
/* enabled + ISO timestamps) and the durable, user-editable registry    */
/* over it. The class is named UserAgentRegistry because `AgentRegistry`*/
/* above already owns the planner-catalog name (phase 19); both live   */
/* in this file, side by side, fully additive.                         */
/*                                                                     */
/* Persists atomically to <root>/agents.json (writeJsonAtomic),        */
/* validates every registration against an optional ModelRegistry       */
/* lookup and returns defensive copies (same pattern as AccountRegistry)*/
/* so callers can never mutate stored state. Subscribers are notified   */
/* on register/update/delete (in-memory only; never persisted).        */
/* ------------------------------------------------------------------ */

export type AgentRole =
  | "planner"
  | "researcher"
  | "coder"
  | "tester"
  | "reviewer"
  | "security"
  | "custom";

export interface Agent {
  id: string;
  name: string;
  description: string;
  role: AgentRole;
  model: string;
  skills: string[];
  tools: string[];
  permissions: string[];
  contextWindow: number;
  maxTokens: number;
  temperature: number;
  systemPrompt: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AgentFileV1 {
  version: 1;
  agents: Agent[];
}

/** Model lookup used to validate `agent.model` exists in the model registry. */
export type ModelLookup = (modelId: string) => boolean;

const AGENT_ROLES: readonly AgentRole[] = ["planner", "researcher", "coder", "tester", "reviewer", "security", "custom"];
const AGENT_ID_PATTERN = /^agent_[A-Za-z0-9_-]{1,64}$/u;

function copyAgent(agent: Agent): Agent {
  return {
    ...agent,
    skills: [...agent.skills],
    tools: [...agent.tools],
    permissions: [...agent.permissions],
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

function nextAgentId(): string {
  return `agent_${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

export class UserAgentRegistry {
  private readonly agents = new Map<string, Agent>();
  private readonly listeners = new Set<(agent: Agent) => void>();
  private readonly storagePath: string;
  private readonly modelLookup: ModelLookup | null;
  private loaded = false;

  constructor(storagePath: string, modelLookup: ModelLookup | null = null) {
    this.storagePath = storagePath;
    this.modelLookup = modelLookup;
  }

  /** Load the persisted file once. Missing file = empty registry (first run). */
  async load(): Promise<void> {
    if (this.loaded) return;
    const result = await readJsonStrict<unknown>(this.storagePath);
    if (result.ok === false) {
      if (result.reason === "missing") {
        this.loaded = true;
        return;
      }
      throw new Error(`corrupted_agents_json_file: ${this.storagePath}`);
    }
    const data = result.value as Partial<AgentFileV1>;
    if (!data || data.version !== 1 || !Array.isArray(data.agents)) {
      throw new Error(`corrupted_agents_json_file: ${this.storagePath}`);
    }
    for (const raw of data.agents) {
      const agent = this.coerceAgent(raw);
      if (agent) this.agents.set(agent.id, agent);
    }
    this.loaded = true;
  }

  /** Persist the current registry atomically. */
  async save(): Promise<void> {
    const payload: AgentFileV1 = { version: 1, agents: this.list() };
    await writeJsonAtomic(this.storagePath, payload);
  }

  /** Validate + coerce a raw JSON object into a trusted Agent (or null). */
  private coerceAgent(raw: unknown): Agent | null {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || !AGENT_ID_PATTERN.test(r.id)) return null;
    if (typeof r.name !== "string" || r.name.trim().length === 0) return null;
    if (typeof r.role !== "string" || !AGENT_ROLES.includes(r.role as AgentRole)) return null;
    const toStrArray = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    return {
      id: r.id,
      name: r.name.trim(),
      description: typeof r.description === "string" ? r.description : "",
      role: r.role as AgentRole,
      model: typeof r.model === "string" ? r.model : "",
      skills: toStrArray(r.skills),
      tools: toStrArray(r.tools),
      permissions: toStrArray(r.permissions),
      contextWindow: typeof r.contextWindow === "number" && r.contextWindow > 0 ? r.contextWindow : 0,
      maxTokens: typeof r.maxTokens === "number" && r.maxTokens > 0 ? r.maxTokens : 0,
      temperature: typeof r.temperature === "number" && r.temperature >= 0 && r.temperature <= 2 ? r.temperature : 0.7,
      systemPrompt: typeof r.systemPrompt === "string" ? r.systemPrompt : "",
      enabled: r.enabled !== false,
      createdAt: typeof r.createdAt === "string" ? r.createdAt : nowIso(),
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : nowIso(),
    };
  }

  /** Subscribe to authoritative agent changes. Returns an unsubscribe fn. */
  subscribe(listener: (agent: Agent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(agent: Agent): void {
    const copy = copyAgent(agent);
    for (const listener of this.listeners) listener(copy);
  }

  /**
   * Register a new agent. `id` is optional and generated when omitted.
   * Validation is fail-closed: bad ids, missing names, unknown roles,
   * unregistered models, out-of-range temperature and non-positive
   * context/maxTokens are all rejected before any state changes.
   */
  async register(input: Omit<Agent, "id" | "createdAt" | "updatedAt"> & { id?: string }): Promise<Agent> {
    await this.load();
    const id = input.id && input.id.trim().length > 0 ? input.id.trim() : nextAgentId();
    if (!AGENT_ID_PATTERN.test(id)) {
      throw new Error(`AgentRegistry: agent id "${id}" must match agent_[A-Za-z0-9_-]{1,64}`);
    }
    if (this.agents.has(id)) {
      throw new Error(`AgentRegistry: الوكيل "${id}" مسجل مسبقًا.`);
    }
    const name = typeof input.name === "string" && input.name.trim().length > 0 ? input.name.trim() : null;
    if (!name) throw new Error("AgentRegistry: agent name must be a non-empty string");
    if (!AGENT_ROLES.includes(input.role)) {
      throw new Error(`AgentRegistry: agent role "${String(input.role)}" must be one of ${AGENT_ROLES.join(", ")}`);
    }
    if (typeof input.model !== "string" || input.model.trim().length === 0) {
      throw new Error("AgentRegistry: agent model must be a non-empty string");
    }
    if (this.modelLookup && !this.modelLookup(input.model)) {
      throw new Error(`AgentRegistry: model "${input.model}" not found in the model registry`);
    }
    if (typeof input.temperature !== "number" || !Number.isFinite(input.temperature) || input.temperature < 0 || input.temperature > 2) {
      throw new Error("AgentRegistry: agent temperature must be a number between 0 and 2");
    }
    for (const [field, value] of [["contextWindow", input.contextWindow], ["maxTokens", input.maxTokens]] as const) {
      if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
        throw new Error(`AgentRegistry: agent ${field} must be a positive integer`);
      }
    }
    const now = nowIso();
    const agent: Agent = {
      id,
      name,
      description: typeof input.description === "string" ? input.description : "",
      role: input.role,
      model: input.model.trim(),
      skills: Array.isArray(input.skills) ? [...input.skills] : [],
      tools: Array.isArray(input.tools) ? [...input.tools] : [],
      permissions: Array.isArray(input.permissions) ? [...input.permissions] : [],
      contextWindow: input.contextWindow,
      maxTokens: input.maxTokens,
      temperature: input.temperature,
      systemPrompt: typeof input.systemPrompt === "string" ? input.systemPrompt : "",
      enabled: input.enabled !== false,
      createdAt: now,
      updatedAt: now,
    };
    this.agents.set(agent.id, copyAgent(agent));
    await this.save();
    this.notify(agent);
    return copyAgent(agent);
  }

  /** Update fields on an existing agent; unknown fields are ignored. */
  async update(id: string, patch: Partial<Omit<Agent, "id" | "createdAt">>): Promise<Agent> {
    await this.load();
    const existing = this.agents.get(id);
    if (!existing) throw new Error(`AgentRegistry: الوكيل "${id}" غير موجود.`);
    const next: Agent = copyAgent(existing);
    if (patch.name !== undefined) {
      const name = typeof patch.name === "string" && patch.name.trim().length > 0 ? patch.name.trim() : null;
      if (!name) throw new Error("AgentRegistry: agent name must be a non-empty string");
      next.name = name;
    }
    if (patch.description !== undefined) next.description = typeof patch.description === "string" ? patch.description : next.description;
    if (patch.role !== undefined) {
      if (!AGENT_ROLES.includes(patch.role)) {
        throw new Error(`AgentRegistry: agent role "${String(patch.role)}" must be one of ${AGENT_ROLES.join(", ")}`);
      }
      next.role = patch.role;
    }
    if (patch.model !== undefined) {
      if (typeof patch.model !== "string" || patch.model.trim().length === 0) {
        throw new Error("AgentRegistry: agent model must be a non-empty string");
      }
      if (this.modelLookup && !this.modelLookup(patch.model)) {
        throw new Error(`AgentRegistry: model "${patch.model}" not found in the model registry`);
      }
      next.model = patch.model.trim();
    }
    if (patch.skills !== undefined) next.skills = Array.isArray(patch.skills) ? [...patch.skills] : next.skills;
    if (patch.tools !== undefined) next.tools = Array.isArray(patch.tools) ? [...patch.tools] : next.tools;
    if (patch.permissions !== undefined) next.permissions = Array.isArray(patch.permissions) ? [...patch.permissions] : next.permissions;
    if (patch.contextWindow !== undefined) {
      if (typeof patch.contextWindow !== "number" || !Number.isInteger(patch.contextWindow) || patch.contextWindow <= 0) {
        throw new Error("AgentRegistry: agent contextWindow must be a positive integer");
      }
      next.contextWindow = patch.contextWindow;
    }
    if (patch.maxTokens !== undefined) {
      if (typeof patch.maxTokens !== "number" || !Number.isInteger(patch.maxTokens) || patch.maxTokens <= 0) {
        throw new Error("AgentRegistry: agent maxTokens must be a positive integer");
      }
      next.maxTokens = patch.maxTokens;
    }
    if (patch.temperature !== undefined) {
      if (typeof patch.temperature !== "number" || !Number.isFinite(patch.temperature) || patch.temperature < 0 || patch.temperature > 2) {
        throw new Error("AgentRegistry: agent temperature must be a number between 0 and 2");
      }
      next.temperature = patch.temperature;
    }
    if (patch.systemPrompt !== undefined) next.systemPrompt = typeof patch.systemPrompt === "string" ? patch.systemPrompt : next.systemPrompt;
    if (patch.enabled !== undefined) next.enabled = patch.enabled === true;
    next.updatedAt = nowIso();
    this.agents.set(id, copyAgent(next));
    await this.save();
    this.notify(next);
    return copyAgent(next);
  }

  /** Remove an agent. Returns false when the id was never registered. */
  async delete(id: string): Promise<boolean> {
    await this.load();
    const existed = this.agents.delete(id);
    if (existed) await this.save();
    return existed;
  }

  get(agentId: string): Agent | undefined {
    const agent = this.agents.get(agentId);
    return agent ? copyAgent(agent) : undefined;
  }

  list(): Agent[] {
    return Array.from(this.agents.values()).map(copyAgent);
  }

  has(agentId: string): boolean {
    return this.agents.has(agentId);
  }

  get size(): number {
    return this.agents.size;
  }
}

/**
 * Deterministic projection of a persisted WorkflowPlan into node → agent
 * edges. Uses the registry to attach role/kind; unknown agent ids resolve to
 * the safe fallback (never throw). Pure: no state, no stores, no IPC.
 */
export function agentPlanView(plan: WorkflowPlan, registry: AgentRegistry): AgentPlanNodeView[] {
  if (!plan || !Array.isArray(plan.nodes)) return [];
  return plan.nodes.map((node) => {
    const agent = registry.resolve(node.assignedTo);
    return {
      nodeId: node.nodeId,
      kind: node.kind,
      title: node.title,
      status: node.status,
      agentId: agent.id,
      agentRole: agent.role,
      agentKind: agent.kind,
      dependsOn: [...node.dependsOn],
      expectedTokens: node.expectedTokens,
      requiresApproval: node.requiresApproval,
    };
  });
}
